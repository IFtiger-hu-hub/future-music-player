mod snapshot;
mod sync;

use crate::matcher::{clean_title, detect_version, fold, Version};
use rusqlite::{params, Connection, Result as SqlResult};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const SCHEMA_SQL: &str = include_str!("schema.sql");
pub const DEFAULT_PROFILE: &str = "local";
const CURRENT_SCHEMA_VERSION: i64 = 2;
const PREPARED_STMT_CACHE_CAPACITY: usize = 64;

static SHARED_DB: OnceLock<Mutex<LibraryDb>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ArtistDto {
    #[serde(default)]
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AlbumDto {
    #[serde(default)]
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceTrackInput {
    pub source: String,
    pub source_track_id: String,
    pub title: String,
    pub artists: Vec<ArtistDto>,
    pub album: Option<AlbumDto>,
    pub duration_ms: Option<i64>,
    pub cover_url: String,
    pub access: String,  // "full" | "preview" | "unknown"
    pub quality: String, // "lossless" | "hires" | "standard"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanonicalRowSummary {
    pub id: String,
    pub title: String,
    pub artists: Vec<ArtistDto>,
    pub album: Option<AlbumDto>,
    pub duration_ms: Option<i64>,
    pub cover_url: String,
    pub merged_into: Option<String>,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct AuthorizedFallbackMatch {
    pub source: String,
    pub source_track_id: String,
    pub quality: String,
    pub duration_seconds: Option<u64>,
    pub score: f64,
}

pub struct LibraryDb {
    pub conn: Connection,
}

pub(crate) fn now_epoch_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub(crate) fn normalize_artists_key(artists: &[ArtistDto]) -> String {
    let mut parts: Vec<String> = Vec::new();
    for a in artists {
        let replaced = a
            .name
            .replace(" / ", "/")
            .replace('、', "/")
            .replace(';', "/")
            .replace(" feat. ", "/")
            .replace(" ft. ", "/")
            .replace(" Feat. ", "/")
            .replace(" Ft. ", "/");
        for seg in replaced.split('/') {
            let f = fold(seg);
            if !f.is_empty() && !parts.contains(&f) {
                parts.push(f);
            }
        }
    }
    parts.sort();
    parts.join("|")
}

/// Parse frontend track IDs (`hw_track_...`, `hw_...`, `ncm_...`, `local_...`, `webdav_...`, `trk_...`)
/// into `(optional_source, stripped_id)`.
pub(crate) fn parse_frontend_track_id(raw: &str) -> (Option<&'static str>, &str) {
    if let Some(rest) = raw.strip_prefix("hw_track_") {
        (Some("huawei"), rest)
    } else if let Some(rest) = raw.strip_prefix("hw_") {
        (Some("huawei"), rest)
    } else if let Some(rest) = raw.strip_prefix("ncm_") {
        (Some("netease"), rest)
    } else if let Some(rest) = raw.strip_prefix("local_") {
        (Some("local"), rest)
    } else if let Some(rest) = raw.strip_prefix("webdav_") {
        (Some("webdav"), rest)
    } else {
        (None, raw)
    }
}

/// Run a closure against the process-wide shared SQLite connection (reusing WAL & bounded page/stmt caches).
pub fn with_shared_db<F, T>(f: F) -> Result<T, String>
where
    F: FnOnce(&LibraryDb) -> Result<T, String>,
{
    if SHARED_DB.get().is_none() {
        let db = LibraryDb::open_default().map_err(|e| format!("无法打开本地音乐数据库: {e}"))?;
        let _ = SHARED_DB.set(Mutex::new(db));
    }
    let mutex = SHARED_DB
        .get()
        .ok_or_else(|| "数据库初始化失败".to_string())?;
    let guard = mutex
        .lock()
        .map_err(|_| "数据库锁异常 (poisoned)".to_string())?;
    f(&guard)
}

impl LibraryDb {
    pub fn open_in_memory() -> SqlResult<Self> {
        let conn = Connection::open_in_memory()?;
        conn.set_prepared_statement_cache_capacity(PREPARED_STMT_CACHE_CAPACITY);
        Self::init(conn)
    }

    pub fn open_path(path: &Path) -> SqlResult<Self> {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(path)?;
        conn.set_prepared_statement_cache_capacity(PREPARED_STMT_CACHE_CAPACITY);
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        let _ = conn.pragma_update(None, "synchronous", "NORMAL");
        let _ = conn.pragma_update(None, "temp_store", "MEMORY");
        let _ = conn.pragma_update(None, "cache_size", -4000); // Limit SQLite page cache to ~4 MiB
        let _ = conn.busy_timeout(std::time::Duration::from_millis(5000));
        Self::init(conn)
    }

    pub fn user_home_dir() -> PathBuf {
        if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                return PathBuf::from(home);
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            if !profile.trim().is_empty() {
                return PathBuf::from(profile);
            }
        }
        if let (Ok(drive), Ok(path)) = (std::env::var("HOMEDRIVE"), std::env::var("HOMEPATH")) {
            let combined = format!("{}{}", drive, path);
            if !combined.trim().is_empty() {
                return PathBuf::from(combined);
            }
        }
        std::env::temp_dir()
    }

    pub fn app_config_dir() -> PathBuf {
        let home = Self::user_home_dir();
        let dot_config = home.join(".config").join("future-music");
        #[cfg(target_os = "windows")]
        {
            if dot_config.exists() {
                return dot_config;
            }
            if let Ok(appdata) = std::env::var("APPDATA") {
                if !appdata.trim().is_empty() {
                    return PathBuf::from(appdata).join("future-music");
                }
            }
            return home.join("AppData").join("Roaming").join("future-music");
        }
        #[cfg(target_os = "macos")]
        {
            if dot_config.exists() {
                return dot_config;
            }
            let mac_support = home
                .join("Library")
                .join("Application Support")
                .join("future-music");
            if mac_support.exists() {
                return mac_support;
            }
            return dot_config;
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
                if !xdg.trim().is_empty() {
                    let xdg_dir = PathBuf::from(xdg).join("future-music");
                    if xdg_dir.exists() || !dot_config.exists() {
                        return xdg_dir;
                    }
                }
            }
            dot_config
        }
    }

    pub fn default_db_path() -> PathBuf {
        Self::app_config_dir().join("library.db")
    }

    pub fn open_default() -> SqlResult<Self> {
        Self::open_path(&Self::default_db_path())
    }

    fn init(conn: Connection) -> SqlResult<Self> {
        let has_migrations: i64 = conn.query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
            [],
            |row| row.get(0),
        )?;

        let now_ms = now_epoch_ms();
        let digest = sha256_hex(SCHEMA_SQL);

        if has_migrations == 0 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(SCHEMA_SQL)?;
            tx.execute(
                "INSERT INTO schema_migrations(version, ddl_digest, applied_at) VALUES(?1, ?2, ?3)",
                params![CURRENT_SCHEMA_VERSION, digest, now_ms],
            )?;
            tx.execute(
                "INSERT OR IGNORE INTO profiles(id, name, created_at) VALUES(?1, 'Default Profile', ?2)",
                params![DEFAULT_PROFILE, now_ms],
            )?;
            tx.commit()?;
        } else {
            let _ = conn.execute(
                "INSERT OR IGNORE INTO profiles(id, name, created_at) VALUES(?1, 'Default Profile', ?2)",
                params![DEFAULT_PROFILE, now_ms],
            );

            let current_ver: i64 = conn
                .query_row(
                    "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);

            if current_ver < 2 {
                Self::migrate_v1_to_v2(&conn, &digest, now_ms)?;
            }
            // Ensure fast lookup index exists on already-migrated v2 DBs without altering table count
            let _ = conn.execute_batch(
                "CREATE INDEX IF NOT EXISTS idx_identity_source_track_id ON source_identities(source_track_id);",
            );
        }

        Ok(Self { conn })
    }

    pub fn migrate_v1_to_v2(conn: &Connection, digest: &str, now_ms: i64) -> SqlResult<()> {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS binding_origins_v2 (
               binding_id INTEGER NOT NULL,
               origin_kind TEXT NOT NULL CHECK(origin_kind IN ('favorites','playlist','local','webdav','legacy')),
               origin_key TEXT NOT NULL,
               active INTEGER NOT NULL CHECK(active IN (0,1)),
               last_seen_run TEXT,
               updated_at INTEGER NOT NULL,
               PRIMARY KEY(binding_id,origin_kind,origin_key)
             );
             INSERT OR IGNORE INTO binding_origins_v2(binding_id, origin_kind, origin_key, active, last_seen_run, updated_at)
               SELECT binding_id, origin_kind, origin_key, active, last_seen_run, updated_at FROM binding_origins;
             DROP TABLE binding_origins;
             ALTER TABLE binding_origins_v2 RENAME TO binding_origins;
             CREATE INDEX IF NOT EXISTS idx_origin_collection ON binding_origins(origin_kind,origin_key,active);
             CREATE INDEX IF NOT EXISTS idx_origin_active_binding ON binding_origins(binding_id) WHERE active=1;
             DROP INDEX IF EXISTS idx_tracks_candidates;
             CREATE INDEX IF NOT EXISTS idx_tracks_candidates ON tracks(norm_title,version_key,norm_artists) WHERE merged_into IS NULL;
             CREATE INDEX IF NOT EXISTS idx_tracks_active_updated ON tracks(updated_at DESC) WHERE merged_into IS NULL;
             CREATE INDEX IF NOT EXISTS idx_identity_source_track_id ON source_identities(source_track_id);",
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO schema_migrations(version, ddl_digest, applied_at) VALUES(2, ?1, ?2)",
            params![digest, now_ms],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn with_savepoint<T>(
        &self,
        name: &str,
        f: impl FnOnce() -> SqlResult<T>,
    ) -> SqlResult<T> {
        self.conn.execute_batch(&format!("SAVEPOINT {name};"))?;
        match f() {
            Ok(val) => {
                self.conn
                    .execute_batch(&format!("RELEASE SAVEPOINT {name};"))?;
                Ok(val)
            }
            Err(err) => {
                let _ = self.conn.execute_batch(&format!(
                    "ROLLBACK TO SAVEPOINT {name}; RELEASE SAVEPOINT {name};"
                ));
                Err(err)
            }
        }
    }

    pub fn table_count(&self) -> SqlResult<usize> {
        let count: i64 = self.conn.query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
            [],
            |row| row.get(0),
        )?;
        Ok(count as usize)
    }

    pub fn canonical_id_for(source: &str, source_track_id: &str) -> String {
        let mut hasher = Sha256::new();
        hasher.update(source.as_bytes());
        hasher.update([0u8]);
        hasher.update(source_track_id.as_bytes());
        let sum = hasher.finalize();
        format!("trk_{}", hex::encode(&sum[..12]))
    }

    pub fn resolve_track_id(&self, track_id: &str) -> Result<String, String> {
        let mut current = track_id.to_string();
        let mut visited = Vec::with_capacity(8);
        let mut stmt = self
            .conn
            .prepare_cached("SELECT merged_into FROM tracks WHERE id = ?1")
            .map_err(|e| e.to_string())?;
        loop {
            if visited.contains(&current) {
                return Err(format!(
                    "cycle detected in merged_into chain starting at {track_id}"
                ));
            }
            visited.push(current.clone());

            let next: Option<Option<String>> = match stmt.query_row(params![current], |row| row.get(0)) {
                Ok(v) => Some(v),
                Err(rusqlite::Error::QueryReturnedNoRows) => None,
                Err(e) => return Err(e.to_string()),
            };

            match next {
                None => return Err(format!("canonical track not found: {current}")),
                Some(None) => return Ok(current),
                Some(Some(parent)) => current = parent,
            }
        }
    }

    pub(crate) fn resolve_frontend_id_to_canonical(&self, raw_id: &str) -> String {
        if raw_id.starts_with("trk_") {
            if let Ok(resolved) = self.resolve_track_id(raw_id) {
                return resolved;
            }
        }
        let (src_opt, stripped) = parse_frontend_track_id(raw_id);
        if let Some(src) = src_opt {
            if src == "webdav" && stripped.starts_with("trk_") {
                if let Ok(resolved) = self.resolve_track_id(stripped) {
                    return resolved;
                }
            }
            if let Ok(mut stmt) = self.conn.prepare_cached(
                "SELECT home_track_id FROM source_identities WHERE source = ?1 AND source_track_id = ?2 LIMIT 1",
            ) {
                if let Ok(home) = stmt.query_row(params![src, stripped], |r| r.get::<_, String>(0)) {
                    return self.resolve_track_id(&home).unwrap_or(home);
                }
            }
        }
        if let Ok(mut stmt) = self.conn.prepare_cached(
            "SELECT home_track_id FROM source_identities WHERE source_track_id = ?1 LIMIT 1",
        ) {
            if let Ok(home) = stmt.query_row(params![stripped], |r| r.get::<_, String>(0)) {
                return self.resolve_track_id(&home).unwrap_or(home);
            }
        }
        raw_id.to_string()
    }

    pub(crate) fn is_merge_blocked(&self, candidate_a: &str, candidate_b: &str) -> bool {
        let mut stmt = match self.conn.prepare_cached(
            "SELECT mb.left_anchors_json, mb.right_anchors_json
             FROM merge_blocks mb
             JOIN merge_decisions md ON md.id = mb.merge_id
             WHERE md.revoked_at IS NOT NULL",
        ) {
            Ok(s) => s,
            Err(_) => return false,
        };
        let rows = match stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        {
            Ok(r) => r,
            Err(_) => return false,
        };
        for row in rows.flatten() {
            let left: Vec<String> = serde_json::from_str(&row.0).unwrap_or_default();
            let right: Vec<String> = serde_json::from_str(&row.1).unwrap_or_default();
            if (left.iter().any(|x| x == candidate_a) && right.iter().any(|x| x == candidate_b))
                || (left.iter().any(|x| x == candidate_b) && right.iter().any(|x| x == candidate_a))
            {
                return true;
            }
        }
        false
    }

    pub fn upsert_account(
        &self,
        source: &str,
        account_key: &str,
        account_label: &str,
        state: &str,
        now_ms: i64,
    ) -> SqlResult<String> {
        let acc_hash = sha256_hex(account_key);
        let acc_id = format!("acc_{}_{}", source, &acc_hash[..16]);
        self.with_savepoint("sp_upsert_account", || {
            self.conn
                .prepare_cached("UPDATE source_accounts SET is_current = 0 WHERE source = ?1")?
                .execute(params![source])?;
            self.conn
                .prepare_cached(
                    "INSERT INTO source_accounts(id, source, account_key, account_label, state, is_current, session_generation, updated_at)
                     VALUES(?1, ?2, ?3, ?4, ?5, 1, 1, ?6)
                     ON CONFLICT(source, account_key) DO UPDATE SET
                       account_label = excluded.account_label,
                       state = excluded.state,
                       is_current = 1,
                       session_generation = source_accounts.session_generation + 1,
                       updated_at = excluded.updated_at",
                )?
                .execute(params![acc_id, source, account_key, account_label, state, now_ms])?;
            let actual_id: String = self
                .conn
                .prepare_cached(
                    "SELECT id FROM source_accounts WHERE source = ?1 AND account_key = ?2",
                )?
                .query_row(params![source, account_key], |r| r.get(0))?;
            Ok(actual_id)
        })
    }

    /// Core cached-prepared-statement track & binding upsert logic (without outer savepoint overhead,
    /// suitable for high-throughput batch transactions).
    pub(crate) fn upsert_track_and_binding_fast(
        &self,
        account_id: &str,
        origin_kind: &str,
        origin_key: &str,
        input: &SourceTrackInput,
        custom_digest: Option<&str>,
        evidence_json: &str,
        now_ms: i64,
    ) -> SqlResult<String> {
        let existing_identity: Option<(i64, String, String)> = {
            let mut stmt = self.conn.prepare_cached(
                "SELECT id, home_track_id, metadata_digest FROM source_identities WHERE source = ?1 AND source_track_id = ?2",
            )?;
            match stmt.query_row(params![input.source, input.source_track_id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            }) {
                Ok(v) => Some(v),
                Err(rusqlite::Error::QueryReturnedNoRows) => None,
                Err(e) => return Err(e),
            }
        };

        let safe_duration_ms = input.duration_ms.filter(|&d| d >= 0);

        // Fast path for unchanged incremental local scans: skip string folding & track updates
        if let (Some((id_row, home_id, old_digest)), Some(new_dig)) = (&existing_identity, custom_digest) {
            if old_digest == new_dig {
                let resolved = self.resolve_track_id(home_id).unwrap_or_else(|_| home_id.clone());
                self.upsert_binding_and_origin(*id_row, account_id, origin_kind, origin_key, input, evidence_json, now_ms)?;
                return Ok(resolved);
            }
        }

        let artists_json = serde_json::to_string(&input.artists).unwrap_or_else(|_| "[]".into());
        let album_json = match &input.album {
            Some(a) => serde_json::to_string(a).unwrap_or_else(|_| "null".into()),
            None => "null".into(),
        };
        let version: Version = detect_version(&[
            input.title.as_str(),
            input.album.as_ref().map(|a| a.title.as_str()).unwrap_or(""),
        ]);
        let version_json = serde_json::to_string(&version).unwrap_or_else(|_| "{}".into());
        let version_key = version.key();
        let norm_title = fold(&clean_title(&input.title));
        let norm_artists = normalize_artists_key(&input.artists);

        let metadata_digest = match custom_digest {
            Some(d) => d.to_string(),
            None => {
                let mut digest_hasher = Sha256::new();
                digest_hasher.update(input.title.as_bytes());
                digest_hasher.update(artists_json.as_bytes());
                hex::encode(digest_hasher.finalize())
            }
        };

        let (identity_id, canonical_track_id) = if let Some((id_row, home_id, _)) = existing_identity {
            let resolved = self.resolve_track_id(&home_id).unwrap_or(home_id);
            if !input.cover_url.trim().is_empty() || safe_duration_ms.is_some() {
                let _ = self
                    .conn
                    .prepare_cached(
                        "UPDATE tracks
                         SET cover_url = CASE WHEN trim(cover_url) = '' AND trim(?1) <> '' THEN ?1 ELSE cover_url END,
                             duration_ms = COALESCE(duration_ms, ?2),
                             updated_at = ?3
                         WHERE id = ?4",
                    )?
                    .execute(params![input.cover_url, safe_duration_ms, now_ms, resolved]);
            }
            if custom_digest.is_some() {
                let _ = self
                    .conn
                    .prepare_cached(
                        "UPDATE source_identities
                         SET title = ?1, artists_json = ?2, album_json = ?3, cover_url = ?4,
                             duration_ms = COALESCE(?5, duration_ms), metadata_digest = ?6,
                             revision = revision + 1, updated_at = ?7
                         WHERE id = ?8",
                    )?
                    .execute(params![
                        input.title,
                        artists_json,
                        album_json,
                        input.cover_url,
                        safe_duration_ms,
                        metadata_digest,
                        now_ms,
                        id_row
                    ]);
            }
            (id_row, resolved)
        } else {
            let new_id = Self::canonical_id_for(&input.source, &input.source_track_id);
            let candidate_id: Option<String> = {
                let mut cstmt = self.conn.prepare_cached(
                    "SELECT id FROM tracks WHERE merged_into IS NULL AND norm_title = ?1 AND version_key = ?2 AND norm_artists = ?3 LIMIT 5",
                )?;
                let crows = cstmt.query_map(
                    params![norm_title, version_key, norm_artists],
                    |r| r.get::<_, String>(0),
                )?;
                let mut chosen = None;
                for cid in crows.flatten() {
                    if !self.is_merge_blocked(&cid, &new_id) {
                        chosen = Some(cid);
                        break;
                    }
                }
                chosen
            };

            let home_track_id = if let Some(existing_track_id) = candidate_id {
                if !input.cover_url.trim().is_empty() || safe_duration_ms.is_some() {
                    let _ = self
                        .conn
                        .prepare_cached(
                            "UPDATE tracks
                             SET cover_url = CASE WHEN trim(cover_url) = '' AND trim(?1) <> '' THEN ?1 ELSE cover_url END,
                                 duration_ms = COALESCE(duration_ms, ?2),
                                 updated_at = ?3
                             WHERE id = ?4",
                        )?
                        .execute(params![
                            input.cover_url,
                            safe_duration_ms,
                            now_ms,
                            existing_track_id
                        ]);
                }
                existing_track_id
            } else {
                self.conn
                    .prepare_cached(
                        "INSERT OR IGNORE INTO tracks(
                            id, title, artists_json, album_json, version_json, version_key,
                            cover_url, duration_ms, norm_title, norm_artists, merged_into,
                            revision, created_at, updated_at
                        ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, 1, ?11, ?11)",
                    )?
                    .execute(params![
                        new_id,
                        input.title,
                        artists_json,
                        album_json,
                        version_json,
                        version_key,
                        input.cover_url,
                        safe_duration_ms,
                        norm_title,
                        norm_artists,
                        now_ms
                    ])?;
                let mut ta_stmt = self.conn.prepare_cached(
                    "INSERT OR IGNORE INTO track_artists(track_id, artist_norm) VALUES(?1, ?2)",
                )?;
                for artist in &input.artists {
                    let af = fold(&artist.name);
                    if !af.is_empty() {
                        ta_stmt.execute(params![new_id, af])?;
                    }
                }
                new_id
            };

            self.conn
                .prepare_cached(
                    "UPDATE library_clock SET import_seq = import_seq + 1, revision = revision + 1 WHERE singleton = 1",
                )?
                .execute([])?;
            let import_seq: i64 = self
                .conn
                .prepare_cached("SELECT import_seq FROM library_clock WHERE singleton = 1")?
                .query_row([], |r| r.get(0))?;

            self.conn
                .prepare_cached(
                    "INSERT INTO source_identities(
                        source, source_track_id, home_track_id, import_seq, first_imported_at,
                        title, artists_json, album_json, version_json, version_key,
                        cover_url, duration_ms, metadata_digest, revision, updated_at
                    ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 1, ?5)",
                )?
                .execute(params![
                    input.source,
                    input.source_track_id,
                    home_track_id,
                    import_seq,
                    now_ms,
                    input.title,
                    artists_json,
                    album_json,
                    version_json,
                    version_key,
                    input.cover_url,
                    safe_duration_ms,
                    metadata_digest
                ])?;
            let id_row = self.conn.last_insert_rowid();
            (id_row, home_track_id)
        };

        self.upsert_binding_and_origin(
            identity_id,
            account_id,
            origin_kind,
            origin_key,
            input,
            evidence_json,
            now_ms,
        )?;
        Ok(canonical_track_id)
    }

    fn upsert_binding_and_origin(
        &self,
        identity_id: i64,
        account_id: &str,
        origin_kind: &str,
        origin_key: &str,
        input: &SourceTrackInput,
        evidence_json: &str,
        now_ms: i64,
    ) -> SqlResult<()> {
        self.conn
            .prepare_cached(
                "INSERT INTO source_bindings(identity_id, account_id, access, quality, evidence_json, last_seen_at)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(identity_id, account_id) DO UPDATE SET
                   access = excluded.access,
                   quality = excluded.quality,
                   evidence_json = excluded.evidence_json,
                   last_seen_at = excluded.last_seen_at",
            )?
            .execute(params![
                identity_id,
                account_id,
                input.access,
                input.quality,
                evidence_json,
                now_ms
            ])?;

        let binding_id: i64 = self
            .conn
            .prepare_cached(
                "SELECT id FROM source_bindings WHERE identity_id = ?1 AND account_id = ?2",
            )?
            .query_row(params![identity_id, account_id], |r| r.get(0))?;

        self.conn
            .prepare_cached(
                "INSERT INTO binding_origins(binding_id, origin_kind, origin_key, active, updated_at)
                 VALUES(?1, ?2, ?3, 1, ?4)
                 ON CONFLICT(binding_id, origin_kind, origin_key) DO UPDATE SET
                   active = 1,
                   updated_at = excluded.updated_at",
            )?
            .execute(params![binding_id, origin_kind, origin_key, now_ms])?;
        Ok(())
    }

    pub fn upsert_track_and_binding(
        &self,
        account_id: &str,
        origin_kind: &str,
        origin_key: &str,
        input: &SourceTrackInput,
        now_ms: i64,
    ) -> SqlResult<String> {
        self.with_savepoint("sp_upsert_track", || {
            self.upsert_track_and_binding_fast(
                account_id,
                origin_kind,
                origin_key,
                input,
                None,
                "{}",
                now_ms,
            )
        })
    }

    pub(crate) fn add_favorite_fast(
        &self,
        resolved_track_id: &str,
        pos: i64,
        now_ms: i64,
    ) -> SqlResult<bool> {
        let changed = self
            .conn
            .prepare_cached(
                "INSERT OR IGNORE INTO favorites(profile_id, track_id, position, added_at)
                 VALUES(?1, ?2, ?3, ?4)",
            )?
            .execute(params![DEFAULT_PROFILE, resolved_track_id, pos, now_ms])?;
        self.conn
            .prepare_cached(
                "INSERT OR IGNORE INTO member_refs(owner_kind, owner_id, ref_key, anchor_track_id, position, added_at, revision)
                 VALUES('favorites', ?1, ?2, ?2, ?3, ?4, 1)",
            )?
            .execute(params![DEFAULT_PROFILE, resolved_track_id, pos, now_ms])?;
        Ok(changed > 0)
    }

    pub fn add_favorite(&self, track_id: &str, now_ms: i64) -> SqlResult<()> {
        let resolved = self
            .resolve_track_id(track_id)
            .unwrap_or_else(|_| track_id.to_string());
        self.with_savepoint("sp_add_fav", || {
            let next_pos: i64 = self
                .conn
                .prepare_cached(
                    "SELECT COALESCE(MAX(position) + 1, 0) FROM favorites WHERE profile_id = ?1",
                )?
                .query_row(params![DEFAULT_PROFILE], |r| r.get(0))?;
            let _ = self.add_favorite_fast(&resolved, next_pos, now_ms)?;
            Ok(())
        })
    }

    pub fn deactivate_origin(
        &self,
        origin_kind: &str,
        origin_key: &str,
        now_ms: i64,
    ) -> SqlResult<()> {
        self.conn
            .prepare_cached(
                "UPDATE binding_origins SET active = 0, updated_at = ?3 WHERE origin_kind = ?1 AND origin_key = ?2",
            )?
            .execute(params![origin_kind, origin_key, now_ms])?;
        Ok(())
    }

    pub fn merge_tracks(
        &self,
        winner_id: &str,
        loser_id: &str,
        method: &str,
        score: f64,
        now_ms: i64,
    ) -> Result<String, String> {
        let w = self.resolve_track_id(winner_id)?;
        let l = self.resolve_track_id(loser_id)?;
        if w == l {
            return Err("cannot merge a track into itself".into());
        }

        let digest_input = format!("{w}|{l}|{method}|{now_ms}");
        let decision_digest = sha256_hex(&digest_input);
        let merge_id = format!("mrg_{}", &decision_digest[..16]);

        self.with_savepoint("sp_merge_tracks", || {
            self.conn.execute(
                "UPDATE tracks SET merged_into = ?1, revision = revision + 1, updated_at = ?2 WHERE id = ?3",
                params![w, now_ms, l],
            )?;

            self.conn.execute(
                "UPDATE OR IGNORE favorites SET track_id = ?1 WHERE track_id = ?2",
                params![w, l],
            )?;
            self.conn
                .execute("DELETE FROM favorites WHERE track_id = ?1", params![l])?;

            self.conn.execute(
                "INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position, added_at)
                 SELECT playlist_id, ?1, position, added_at FROM playlist_tracks WHERE track_id = ?2",
                params![w, l],
            )?;
            self.conn.execute(
                "DELETE FROM playlist_tracks WHERE track_id = ?1",
                params![l],
            )?;

            self.conn.execute(
                "INSERT INTO merge_decisions(
                    id, left_track_id, right_track_id, winner_track_id, loser_track_id,
                    method, score, rules_version, template_version, decision_digest,
                    applied_revision, created_at
                ) VALUES(?1, ?2, ?3, ?2, ?3, ?4, ?5, 'v1', 'v1', ?6, 1, ?7)",
                params![merge_id, w, l, method, score, decision_digest, now_ms],
            )?;

            let before_json = json!({ "merged_into": null }).to_string();
            let after_json = json!({ "merged_into": w }).to_string();
            self.conn.execute(
                "INSERT INTO merge_before(merge_id, format_version, seq, entity_kind, entity_key, changed_fields_json, before_json, after_json)
                 VALUES(?1, 1, 1, 'track', ?2, '[\"merged_into\"]', ?3, ?4)",
                params![merge_id, l, before_json, after_json],
            )?;

            Ok(())
        })
        .map_err(|e| e.to_string())?;

        Ok(merge_id)
    }

    pub fn undo_merge(&self, merge_id: &str, now_ms: i64) -> Result<(), String> {
        let (winner_id, loser_id): (String, String) = self
            .conn
            .query_row(
                "SELECT winner_track_id, loser_track_id FROM merge_decisions WHERE id = ?1 AND revoked_at IS NULL",
                params![merge_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;

        self.with_savepoint("sp_undo_merge", || {
            self.conn.execute(
                "UPDATE tracks SET merged_into = NULL, revision = revision + 1, updated_at = ?2 WHERE id = ?1",
                params![loser_id, now_ms],
            )?;

            self.conn.execute(
                "UPDATE merge_decisions SET revoked_at = ?2 WHERE id = ?1",
                params![merge_id, now_ms],
            )?;

            if let Ok((orig_pos, orig_added)) = self.conn.query_row(
                "SELECT position, added_at FROM member_refs WHERE owner_kind='favorites' AND anchor_track_id = ?1 LIMIT 1",
                params![loser_id],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            ) {
                self.conn.execute(
                    "INSERT OR IGNORE INTO favorites(profile_id, track_id, position, added_at)
                     VALUES(?1, ?2, ?3, ?4)",
                    params![DEFAULT_PROFILE, loser_id, orig_pos, orig_added],
                )?;
            }

            let left_json = json!([winner_id]).to_string();
            let right_json = json!([loser_id]).to_string();
            self.conn.execute(
                "INSERT INTO merge_blocks(merge_id, chunk_no, format_version, left_anchors_json, right_anchors_json, created_at)
                 VALUES(?1, 0, 1, ?2, ?3, ?4)",
                params![merge_id, left_json, right_json, now_ms],
            )?;

            Ok(())
        })
        .map_err(|e| e.to_string())
    }

    pub(crate) fn load_merged_into_map(&self) -> SqlResult<HashMap<String, Option<String>>> {
        let mut map = HashMap::new();
        let mut stmt = self
            .conn
            .prepare_cached("SELECT id, merged_into FROM tracks")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })?;
        for row in rows.flatten() {
            map.insert(row.0, row.1);
        }
        Ok(map)
    }

    pub(crate) fn resolve_from_map(
        map: &HashMap<String, Option<String>>,
        start: &str,
    ) -> String {
        let mut current = start.to_string();
        let mut hops = 0usize;
        while hops < 16 {
            match map.get(&current) {
                Some(Some(parent)) if parent != &current => {
                    current = parent.clone();
                    hops += 1;
                }
                _ => break,
            }
        }
        current
    }

    pub fn set_favorite(
        &self,
        raw_track_id: &str,
        is_favorite: bool,
        now_ms: i64,
    ) -> SqlResult<()> {
        let canon_id = self.resolve_frontend_id_to_canonical(raw_track_id);
        if is_favorite {
            self.add_favorite(&canon_id, now_ms)?;
        } else {
            self.with_savepoint("sp_unset_fav", || {
                self.conn
                    .prepare_cached("DELETE FROM favorites WHERE profile_id = ?1 AND track_id = ?2")?
                    .execute(params![DEFAULT_PROFILE, canon_id])?;
                self.conn
                    .prepare_cached(
                        "DELETE FROM member_refs WHERE owner_kind = 'favorites' AND owner_id = ?1 AND anchor_track_id = ?2",
                    )?
                    .execute(params![DEFAULT_PROFILE, canon_id])?;
                Ok(())
            })?;
        }
        Ok(())
    }

    pub fn upsert_local_playlist(
        &self,
        playlist_id: &str,
        name: &str,
        description: &str,
        track_ids: &[String],
        now_ms: i64,
    ) -> SqlResult<()> {
        let tx = self.conn.unchecked_transaction()?;
        self.conn
            .prepare_cached(
                "INSERT INTO playlists(
                    id, profile_id, kind, source, source_playlist_id, name, description,
                    cover_url, track_count, revision, created_at, updated_at
                ) VALUES(?1, ?2, 'local', NULL, NULL, ?3, ?4, '', ?5, 1, ?6, ?6)
                ON CONFLICT(id) DO UPDATE SET
                  name = excluded.name,
                  description = excluded.description,
                  track_count = excluded.track_count,
                  revision = playlists.revision + 1,
                  updated_at = excluded.updated_at",
            )?
            .execute(params![
                playlist_id,
                DEFAULT_PROFILE,
                name,
                description,
                track_ids.len() as i64,
                now_ms
            ])?;
        self.conn
            .prepare_cached("DELETE FROM playlist_tracks WHERE playlist_id = ?1")?
            .execute(params![playlist_id])?;
        {
            let mut ins_stmt = self.conn.prepare_cached(
                "INSERT OR REPLACE INTO playlist_tracks(playlist_id, track_id, position, added_at)
                 VALUES(?1, ?2, ?3, ?4)",
            )?;
            for (pos, tid) in track_ids.iter().enumerate() {
                let canon_id = self.resolve_frontend_id_to_canonical(tid);
                let _ = ins_stmt.execute(params![playlist_id, canon_id, pos as i64, now_ms]);
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn rename_local_playlist(
        &self,
        playlist_id: &str,
        name: &str,
        description: &str,
        now_ms: i64,
    ) -> SqlResult<()> {
        self.conn
            .prepare_cached(
                "UPDATE playlists
                 SET name = ?2, description = ?3, revision = revision + 1, updated_at = ?4
                 WHERE id = ?1 AND kind = 'local'",
            )?
            .execute(params![playlist_id, name, description, now_ms])?;
        Ok(())
    }

    pub fn delete_local_playlist(&self, playlist_id: &str) -> SqlResult<()> {
        let tx = self.conn.unchecked_transaction()?;
        self.conn
            .prepare_cached("DELETE FROM playlist_tracks WHERE playlist_id = ?1")?
            .execute(params![playlist_id])?;
        self.conn
            .prepare_cached("DELETE FROM playlists WHERE id = ?1 AND kind = 'local'")?
            .execute(params![playlist_id])?;
        tx.commit()?;
        Ok(())
    }
}
