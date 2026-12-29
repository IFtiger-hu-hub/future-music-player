use crate::db::{AlbumDto, ArtistDto, LibraryDb, SourceTrackInput, DEFAULT_PROFILE};
use crate::local_scanner::CachedLocalEntry;
use rusqlite::{params, Result as SqlResult};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

impl LibraryDb {
    fn next_favorite_position(&self) -> SqlResult<i64> {
        self.conn
            .prepare_cached(
                "SELECT COALESCE(MAX(position) + 1, 0) FROM favorites WHERE profile_id = ?1",
            )?
            .query_row(params![DEFAULT_PROFILE], |r| r.get(0))
    }

    /// Persist a full Huawei Music cloud sync (favorites + playlists) in one batch transaction
    /// using cached prepared statements.
    pub fn persist_huawei_sync(
        &self,
        sns_user_id: &str,
        tracks: &[Value],
        playlists: &[Value],
        now_ms: i64,
    ) -> SqlResult<()> {
        let tx = self.conn.unchecked_transaction()?;
        let acc_id = self.upsert_account(
            "huawei",
            sns_user_id,
            &format!("华为账号 · {sns_user_id}"),
            "logged_in",
            now_ms,
        )?;

        let mut next_fav_pos = self.next_favorite_position()?;

        for t in tracks {
            let Some(cid) = t.get("sourceTrackId").and_then(|v| v.as_str()) else {
                continue;
            };
            let title = t.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
            if cid.is_empty() || title.is_empty() {
                continue;
            }
            let artists: Vec<ArtistDto> = t
                .get("artists")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|a| a.as_str())
                        .map(|name| ArtistDto {
                            id: String::new(),
                            name: name.to_string(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let album_title = t.get("album").and_then(|v| v.as_str()).unwrap_or("");
            let dur_secs = t
                .get("durationSeconds")
                .and_then(|v| v.as_i64())
                .filter(|&d| d >= 0)
                .unwrap_or(225);
            let cover = t
                .get("coverUrl")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            let input = SourceTrackInput {
                source: "huawei".into(),
                source_track_id: cid.to_string(),
                title: title.to_string(),
                artists,
                album: if album_title.is_empty() {
                    None
                } else {
                    Some(AlbumDto {
                        id: String::new(),
                        title: album_title.to_string(),
                    })
                },
                duration_ms: Some(dur_secs.saturating_mul(1000)),
                cover_url: cover,
                access: "full".into(),
                quality: "lossless".into(),
            };

            if let Ok(canon_id) = self.upsert_track_and_binding_fast(
                &acc_id,
                "favorites",
                "huawei:fav",
                &input,
                None,
                "{}",
                now_ms,
            ) {
                if let Ok(true) = self.add_favorite_fast(&canon_id, next_fav_pos, now_ms) {
                    next_fav_pos += 1;
                }
            }
        }

        for p in playlists {
            let Some(raw_pid) = p
                .get("sourcePlaylistId")
                .and_then(|v| v.as_str())
                .or_else(|| p.get("id").and_then(|v| v.as_str()))
            else {
                continue;
            };
            let source_pid = raw_pid.strip_prefix("pl_hw_").unwrap_or(raw_pid);
            let name = p
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("华为云端歌单");
            let desc = p
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("来自华为音乐账号云端歌单");
            let cover = p.get("coverUrl").and_then(|v| v.as_str()).unwrap_or("");
            let track_count = p
                .get("trackCount")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                .max(0);
            let pl_id = format!("pl_hw_{source_pid}");

            self.conn
                .prepare_cached(
                    "INSERT INTO playlists(
                        id, profile_id, kind, source, source_playlist_id, name, description,
                        cover_url, track_count, revision, created_at, updated_at, last_synced_at
                    ) VALUES(?1, ?2, 'imported', 'huawei', ?3, ?4, ?5, ?6, ?7, 1, ?8, ?8, ?8)
                    ON CONFLICT(id) DO UPDATE SET
                      name = excluded.name,
                      description = excluded.description,
                      cover_url = excluded.cover_url,
                      track_count = excluded.track_count,
                      revision = playlists.revision + 1,
                      updated_at = excluded.updated_at,
                      last_synced_at = excluded.last_synced_at",
                )?
                .execute(params![
                    pl_id,
                    DEFAULT_PROFILE,
                    source_pid,
                    name,
                    desc,
                    cover,
                    track_count,
                    now_ms
                ])?;

            if let Some(tids) = p.get("trackIds").and_then(|v| v.as_array()) {
                self.conn
                    .prepare_cached("DELETE FROM playlist_tracks WHERE playlist_id = ?1")?
                    .execute(params![pl_id])?;
                let mut home_stmt = self.conn.prepare_cached(
                    "SELECT home_track_id FROM source_identities WHERE source='huawei' AND source_track_id=?1",
                )?;
                let mut ins_stmt = self.conn.prepare_cached(
                    "INSERT OR REPLACE INTO playlist_tracks(playlist_id, track_id, position, added_at)
                     VALUES(?1, ?2, ?3, ?4)",
                )?;
                for (pos, tid_val) in tids.iter().enumerate() {
                    if let Some(raw_tid) = tid_val.as_str() {
                        let cid = raw_tid
                            .strip_prefix("hw_track_")
                            .or_else(|| raw_tid.strip_prefix("hw_"))
                            .unwrap_or(raw_tid);
                        let canon_id = home_stmt
                            .query_row(params![cid], |r| r.get::<_, String>(0))
                            .map(|h| self.resolve_track_id(&h).unwrap_or(h))
                            .unwrap_or_else(|_| self.resolve_frontend_id_to_canonical(raw_tid));
                        let _ = ins_stmt.execute(params![pl_id, canon_id, pos as i64, now_ms]);
                    }
                }
            }
        }

        tx.commit()?;
        Ok(())
    }

    /// Persist a NetEase Cloud Music sync (Guest Mode or logged-in) into SQLite.
    /// Records VIP-restricted tracks with `access = "preview"` so cross-source fallback metadata is accurate.
    pub fn persist_netease_sync(
        &self,
        uid: &str,
        nickname: &str,
        tracks: &[Value],
        playlists: &[Value],
        now_ms: i64,
    ) -> SqlResult<()> {
        let tx = self.conn.unchecked_transaction()?;
        let label = if nickname.trim().is_empty() {
            format!("网易云 · {uid}")
        } else {
            format!("网易云 · {}", nickname.trim())
        };
        let acc_id = self.upsert_account("netease", uid, &label, "logged_in", now_ms)?;
        let mut next_fav_pos = self.next_favorite_position()?;

        let parse_ncm_value = |t: &Value| -> Option<SourceTrackInput> {
            let cid = t.get("sourceTrackId").and_then(|v| v.as_str())?.trim();
            let title = t.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
            if cid.is_empty() || title.is_empty() {
                return None;
            }
            let artists: Vec<ArtistDto> = t
                .get("artists")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|a| a.as_str())
                        .map(|name| ArtistDto {
                            id: String::new(),
                            name: name.to_string(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let album_title = t.get("album").and_then(|v| v.as_str()).unwrap_or("");
            let dur_secs = t
                .get("durationSeconds")
                .and_then(|v| v.as_i64())
                .filter(|&d| d >= 0)
                .unwrap_or(225);
            let cover = t
                .get("coverUrl")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let is_vip = t.get("isVip").and_then(|v| v.as_bool()).unwrap_or(false);
            let access = t
                .get("access")
                .and_then(|v| v.as_str())
                .filter(|a| matches!(*a, "full" | "preview" | "unknown"))
                .unwrap_or(if is_vip { "preview" } else { "full" });

            Some(SourceTrackInput {
                source: "netease".into(),
                source_track_id: cid.to_string(),
                title: title.to_string(),
                artists,
                album: if album_title.is_empty() {
                    None
                } else {
                    Some(AlbumDto {
                        id: String::new(),
                        title: album_title.to_string(),
                    })
                },
                duration_ms: Some(dur_secs.saturating_mul(1000)),
                cover_url: cover,
                access: access.into(),
                quality: "standard".into(),
            })
        };

        for t in tracks {
            let Some(input) = parse_ncm_value(t) else {
                continue;
            };
            if let Ok(canon_id) = self.upsert_track_and_binding_fast(
                &acc_id,
                "favorites",
                "netease:fav",
                &input,
                None,
                "{}",
                now_ms,
            ) {
                if let Ok(true) = self.add_favorite_fast(&canon_id, next_fav_pos, now_ms) {
                    next_fav_pos += 1;
                }
            }
        }

        for p in playlists {
            let Some(raw_pid) = p
                .get("sourcePlaylistId")
                .and_then(|v| v.as_str())
                .or_else(|| p.get("id").and_then(|v| v.as_str()))
            else {
                continue;
            };
            let source_pid = raw_pid.strip_prefix("pl_ncm_").unwrap_or(raw_pid);
            let name = p
                .get("name")
                .or_else(|| p.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("网易云歌单");
            let desc = p
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("来自网易云音乐歌单");
            let cover = p.get("coverUrl").and_then(|v| v.as_str()).unwrap_or("");
            let track_count = p
                .get("trackCount")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                .max(0);
            let pl_id = format!("pl_ncm_{source_pid}");

            // Also persist embedded playlist track objects if not in favorites
            if let Some(pl_track_objs) = p.get("tracks").and_then(|v| v.as_array()) {
                let origin_key = format!("netease:pl:{source_pid}");
                for t_obj in pl_track_objs {
                    if let Some(input) = parse_ncm_value(t_obj) {
                        let _ = self.upsert_track_and_binding_fast(
                            &acc_id,
                            "playlist",
                            &origin_key,
                            &input,
                            None,
                            "{}",
                            now_ms,
                        );
                    }
                }
            }

            self.conn
                .prepare_cached(
                    "INSERT INTO playlists(
                        id, profile_id, kind, source, source_playlist_id, name, description,
                        cover_url, track_count, revision, created_at, updated_at, last_synced_at
                    ) VALUES(?1, ?2, 'imported', 'netease', ?3, ?4, ?5, ?6, ?7, 1, ?8, ?8, ?8)
                    ON CONFLICT(id) DO UPDATE SET
                      name = excluded.name,
                      description = excluded.description,
                      cover_url = excluded.cover_url,
                      track_count = excluded.track_count,
                      revision = playlists.revision + 1,
                      updated_at = excluded.updated_at,
                      last_synced_at = excluded.last_synced_at",
                )?
                .execute(params![
                    pl_id,
                    DEFAULT_PROFILE,
                    source_pid,
                    name,
                    desc,
                    cover,
                    track_count,
                    now_ms
                ])?;

            if let Some(tids) = p.get("trackIds").and_then(|v| v.as_array()) {
                self.conn
                    .prepare_cached("DELETE FROM playlist_tracks WHERE playlist_id = ?1")?
                    .execute(params![pl_id])?;
                let mut home_stmt = self.conn.prepare_cached(
                    "SELECT home_track_id FROM source_identities WHERE source='netease' AND source_track_id=?1",
                )?;
                let mut ins_stmt = self.conn.prepare_cached(
                    "INSERT OR REPLACE INTO playlist_tracks(playlist_id, track_id, position, added_at)
                     VALUES(?1, ?2, ?3, ?4)",
                )?;
                for (pos, tid_val) in tids.iter().enumerate() {
                    if let Some(raw_tid) = tid_val.as_str() {
                        let cid = raw_tid.strip_prefix("ncm_").unwrap_or(raw_tid);
                        let canon_id = home_stmt
                            .query_row(params![cid], |r| r.get::<_, String>(0))
                            .map(|h| self.resolve_track_id(&h).unwrap_or(h))
                            .unwrap_or_else(|_| self.resolve_frontend_id_to_canonical(raw_tid));
                        let _ = ins_stmt.execute(params![pl_id, canon_id, pos as i64, now_ms]);
                    }
                }
            }
        }

        tx.commit()?;
        Ok(())
    }

    /// Loads previously scanned local tracks and their `stat_v1:...` digests for fast incremental re-scans.
    pub fn load_local_incremental_cache(&self) -> SqlResult<HashMap<String, CachedLocalEntry>> {
        let mut out = HashMap::new();
        let mut stmt = self.conn.prepare_cached(
            "SELECT si.source_track_id, si.metadata_digest, si.title, si.artists_json,
                    si.album_json, si.duration_ms, si.cover_url,
                    COALESCE(sb.access, 'full'), COALESCE(sb.quality, 'lossless')
             FROM source_identities si
             LEFT JOIN source_bindings sb ON sb.identity_id = si.id
             WHERE si.source = 'local' AND si.metadata_digest LIKE 'stat_v1:%'",
        )?;
        let rows = stmt.query_map([], |r| {
            let path_id: String = r.get(0)?;
            let digest: String = r.get(1)?;
            let title: String = r.get(2)?;
            let artists_raw: String = r.get(3)?;
            let album_raw: String = r.get(4)?;
            let duration_ms: Option<i64> = r.get(5)?;
            let cover_url: String = r.get(6)?;
            let access: String = r.get(7)?;
            let quality: String = r.get(8)?;
            Ok((
                path_id,
                digest,
                title,
                artists_raw,
                album_raw,
                duration_ms,
                cover_url,
                access,
                quality,
            ))
        })?;
        for row in rows.flatten() {
            let (
                path_id,
                stat_digest,
                title,
                artists_raw,
                album_raw,
                duration_ms,
                cover_url,
                access,
                quality,
            ) = row;
            let artists: Vec<ArtistDto> = serde_json::from_str(&artists_raw).unwrap_or_default();
            let album: Option<AlbumDto> = serde_json::from_str(&album_raw).ok();
            out.insert(
                path_id.clone(),
                CachedLocalEntry {
                    stat_digest,
                    track: SourceTrackInput {
                        source: "local".into(),
                        source_track_id: path_id,
                        title,
                        artists,
                        album,
                        duration_ms,
                        cover_url,
                        access,
                        quality,
                    },
                },
            );
        }
        Ok(out)
    }

    pub fn persist_local_tracks_incremental(
        &self,
        tracks: &[SourceTrackInput],
        stat_digests: &HashMap<String, String>,
        sidecar_lrc_set: &HashSet<String>,
        now_ms: i64,
    ) -> SqlResult<()> {
        let tx = self.conn.unchecked_transaction()?;
        let acc_id =
            self.upsert_account("local", "local_disk", "本地无损曲库", "logged_in", now_ms)?;
        for t in tracks {
            let dig = stat_digests.get(&t.source_track_id).map(|s| s.as_str());
            let ev = if sidecar_lrc_set.contains(&t.source_track_id) {
                "{\"hasSidecarLrc\":true}"
            } else {
                "{}"
            };
            let _ = self.upsert_track_and_binding_fast(
                &acc_id,
                "local",
                "local:music",
                t,
                dig,
                ev,
                now_ms,
            );
        }
        tx.commit()?;
        Ok(())
    }

    pub fn persist_local_tracks(&self, tracks: &[SourceTrackInput], now_ms: i64) -> SqlResult<()> {
        self.persist_local_tracks_incremental(
            tracks,
            &HashMap::new(),
            &HashSet::new(),
            now_ms,
        )
    }

    pub fn persist_webdav_tracks(
        &self,
        endpoint: &str,
        tracks: &[SourceTrackInput],
        now_ms: i64,
    ) -> SqlResult<()> {
        let tx = self.conn.unchecked_transaction()?;
        let acc_id = self.upsert_account(
            "webdav",
            endpoint,
            &format!("WebDAV · {endpoint}"),
            "logged_in",
            now_ms,
        )?;
        let pl_id = "pl_webdav_root";
        self.conn
            .prepare_cached(
                "INSERT INTO playlists(
                    id, profile_id, kind, source, source_playlist_id, name, description,
                    cover_url, track_count, revision, created_at, updated_at, last_synced_at
                ) VALUES(?1, ?2, 'imported', 'webdav', ?3, 'WebDAV · 云盘无损曲库', ?4, '', ?5, 1, ?6, ?6, ?6)
                ON CONFLICT(id) DO UPDATE SET
                  description = excluded.description,
                  track_count = excluded.track_count,
                  revision = playlists.revision + 1,
                  updated_at = excluded.updated_at,
                  last_synced_at = excluded.last_synced_at",
            )?
            .execute(params![
                pl_id,
                DEFAULT_PROFILE,
                endpoint,
                format!("来自 WebDAV 挂载源 ({endpoint}) 的无损音频"),
                tracks.len() as i64,
                now_ms
            ])?;
        self.conn
            .prepare_cached("DELETE FROM playlist_tracks WHERE playlist_id = ?1")?
            .execute(params![pl_id])?;
        {
            let mut ins_stmt = self.conn.prepare_cached(
                "INSERT OR REPLACE INTO playlist_tracks(playlist_id, track_id, position, added_at)
                 VALUES(?1, ?2, ?3, ?4)",
            )?;
            for (pos, t) in tracks.iter().enumerate() {
                let canon_id = self.upsert_track_and_binding_fast(
                    &acc_id,
                    "webdav",
                    "webdav:root",
                    t,
                    None,
                    "{}",
                    now_ms,
                )?;
                ins_stmt.execute(params![pl_id, canon_id, pos as i64, now_ms])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}
