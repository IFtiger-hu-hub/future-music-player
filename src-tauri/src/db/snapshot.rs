use crate::db::{
    AlbumDto, ArtistDto, AuthorizedFallbackMatch, CanonicalRowSummary, LibraryDb, DEFAULT_PROFILE,
};
use crate::matcher::{artist_set, clean_title, detect_version, fold, similarity, TrackProbe};
use rusqlite::{params, Result as SqlResult};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

impl LibraryDb {
    /// Finds the best version-compatible authorized track in the user's Local or WebDAV library
    /// using `matcher.rs` similarity scoring (used for policy-compliant NetEase Guest Mode fallback).
    pub fn find_authorized_fallback_match(
        &self,
        wanted_title: &str,
        wanted_artist: &str,
        wanted_duration_secs: Option<f64>,
    ) -> Option<AuthorizedFallbackMatch> {
        let title_trimmed = wanted_title.trim();
        if title_trimmed.is_empty() {
            return None;
        }
        let want_ver = detect_version(&[title_trimmed]);
        let want_version_key = want_ver.key();
        let want_norm_title = fold(&clean_title(title_trimmed));
        if want_norm_title.is_empty() {
            return None;
        }
        let want_artists_vec: Vec<String> = if wanted_artist.trim().is_empty() {
            Vec::new()
        } else {
            vec![wanted_artist.trim().to_string()]
        };
        let want_probe = TrackProbe {
            source: "netease".into(),
            id: "wanted".into(),
            title: title_trimmed.to_string(),
            artists: want_artists_vec.clone(),
            album: None,
            duration_seconds: wanted_duration_secs,
            version: want_ver,
        };

        type CandRow = (
            String,
            String,
            String,
            Option<i64>,
            String,
            String,
            String,
        );
        let mut candidates: Vec<CandRow> = Vec::new();
        let mut seen_identities = HashSet::new();

        // Stage 1: Exact normalized title + version_key lookup via idx_tracks_candidates
        if let Ok(mut stmt) = self.conn.prepare_cached(
            "SELECT t.title, t.artists_json, t.album_json, t.duration_ms,
                    si.source, si.source_track_id, COALESCE(sb.quality, 'lossless')
             FROM tracks t
             JOIN source_identities si ON si.home_track_id = t.id
             LEFT JOIN source_bindings sb ON sb.identity_id = si.id
             WHERE t.merged_into IS NULL
               AND t.norm_title = ?1
               AND t.version_key = ?2
               AND si.source IN ('local', 'webdav')
               AND COALESCE(sb.access, 'full') = 'full'
             LIMIT 24",
        ) {
            if let Ok(rows) = stmt.query_map(params![want_norm_title, want_version_key], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                ))
            }) {
                for row in rows.flatten() {
                    let key = format!("{}:{}", row.4, row.5);
                    if seen_identities.insert(key) {
                        candidates.push(row);
                    }
                }
            }
        }

        // Stage 2: Indexed artist blocking via idx_artist_tracks when titles have minor variant wording
        if candidates.is_empty() && !want_artists_vec.is_empty() {
            for artist_norm in artist_set(&want_artists_vec).into_iter().take(3) {
                if let Ok(mut stmt) = self.conn.prepare_cached(
                    "SELECT t.title, t.artists_json, t.album_json, t.duration_ms,
                            si.source, si.source_track_id, COALESCE(sb.quality, 'lossless')
                     FROM track_artists ta
                     JOIN tracks t ON t.id = ta.track_id
                     JOIN source_identities si ON si.home_track_id = t.id
                     LEFT JOIN source_bindings sb ON sb.identity_id = si.id
                     WHERE ta.artist_norm = ?1
                       AND t.merged_into IS NULL
                       AND t.version_key = ?2
                       AND si.source IN ('local', 'webdav')
                       AND COALESCE(sb.access, 'full') = 'full'
                     LIMIT 40",
                ) {
                    if let Ok(rows) =
                        stmt.query_map(params![artist_norm, want_version_key], |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, String>(2)?,
                                r.get::<_, Option<i64>>(3)?,
                                r.get::<_, String>(4)?,
                                r.get::<_, String>(5)?,
                                r.get::<_, String>(6)?,
                            ))
                        })
                    {
                        for row in rows.flatten() {
                            let key = format!("{}:{}", row.4, row.5);
                            if seen_identities.insert(key) {
                                candidates.push(row);
                            }
                        }
                    }
                }
            }
        }

        let mut best: Option<AuthorizedFallbackMatch> = None;

        for (c_title, c_artists_raw, c_album_raw, c_dur_ms, c_source, c_sid, c_qual) in candidates {
            let artists_dto: Vec<ArtistDto> =
                serde_json::from_str(&c_artists_raw).unwrap_or_default();
            let c_artists: Vec<String> = artists_dto.into_iter().map(|a| a.name).collect();
            let c_album = serde_json::from_str::<AlbumDto>(&c_album_raw)
                .ok()
                .map(|a| a.title);
            let c_dur_secs = c_dur_ms
                .filter(|&ms| ms > 0)
                .map(|ms| (ms as f64) / 1000.0);
            let c_ver = detect_version(&[c_title.as_str(), c_album.as_deref().unwrap_or("")]);

            let cand_probe = TrackProbe {
                source: c_source.clone(),
                id: c_sid.clone(),
                title: c_title,
                artists: c_artists,
                album: c_album,
                duration_seconds: c_dur_secs,
                version: c_ver,
            };

            let base_sim = similarity(&want_probe, &cand_probe);
            let min_threshold = if want_artists_vec.is_empty() {
                0.62
            } else {
                0.72
            };
            if base_sim < min_threshold {
                continue;
            }

            // Slight preference tie-breaker: local lossless/hires > webdav lossless/hires > standard
            let source_bonus = if c_source == "local" { 0.015 } else { 0.0 };
            let qual_bonus = match c_qual.as_str() {
                "hires" => 0.02,
                "lossless" => 0.015,
                _ => 0.0,
            };
            let weighted = base_sim + source_bonus + qual_bonus;

            if best.as_ref().map(|b| weighted > b.score).unwrap_or(true) {
                best = Some(AuthorizedFallbackMatch {
                    source: c_source,
                    source_track_id: c_sid,
                    quality: c_qual,
                    duration_seconds: c_dur_ms.filter(|&d| d > 0).map(|d| (d / 1000) as u64),
                    score: weighted,
                });
            }
        }

        best
    }

    /// List all favorite canonical tracks with their mounted active/inactive source bindings.
    pub fn list_favorites(&self) -> SqlResult<Vec<CanonicalRowSummary>> {
        let merged_map = self.load_merged_into_map()?;
        let mut sources_by_root: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut src_stmt = self.conn.prepare_cached(
                "SELECT si.source, si.home_track_id FROM source_identities si ORDER BY si.import_seq ASC",
            )?;
            let src_rows = src_stmt.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            for sr in src_rows.flatten() {
                let root = Self::resolve_from_map(&merged_map, &sr.1);
                let entry = sources_by_root.entry(root).or_default();
                if !entry.contains(&sr.0) {
                    entry.push(sr.0);
                }
            }
        }

        let mut stmt = self.conn.prepare_cached(
            "SELECT t.id, t.title, t.artists_json, t.album_json, t.duration_ms, t.cover_url, t.merged_into
             FROM favorites f
             JOIN tracks t ON t.id = f.track_id
             WHERE f.profile_id = ?1
             ORDER BY f.position ASC",
        )?;

        let rows = stmt.query_map(params![DEFAULT_PROFILE], |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let artists_raw: String = row.get(2)?;
            let album_raw: String = row.get(3)?;
            let duration_ms: Option<i64> = row.get(4)?;
            let cover_url: String = row.get(5)?;
            let merged_into: Option<String> = row.get(6)?;

            let artists: Vec<ArtistDto> = serde_json::from_str(&artists_raw).unwrap_or_default();
            let album: Option<AlbumDto> = serde_json::from_str(&album_raw).ok();

            Ok((
                id,
                title,
                artists,
                album,
                duration_ms,
                cover_url,
                merged_into,
            ))
        })?;

        let mut out = Vec::new();
        for item in rows {
            let (id, title, artists, album, duration_ms, cover_url, merged_into) = item?;
            let sources = sources_by_root.remove(&id).unwrap_or_default();
            out.push(CanonicalRowSummary {
                id,
                title,
                artists,
                album,
                duration_ms,
                cover_url,
                merged_into,
                sources,
            });
        }
        Ok(out)
    }

    /// Load the persisted library snapshot (tracks + playlists) from the 23-table SQLite database
    /// so the UI boots immediately from local disk without waiting for network calls.
    pub fn load_runtime_snapshot(&self) -> SqlResult<Value> {
        let mut fav_set = HashSet::new();
        {
            let mut fstmt = self
                .conn
                .prepare_cached("SELECT track_id FROM favorites WHERE profile_id = ?1")?;
            let frows = fstmt.query_map(params![DEFAULT_PROFILE], |r| r.get::<_, String>(0))?;
            for fr in frows.flatten() {
                fav_set.insert(fr);
            }
        }

        let merged_map = self.load_merged_into_map()?;
        let total_track_count: i64 = self
            .conn
            .prepare_cached("SELECT count(*) FROM tracks WHERE merged_into IS NULL")?
            .query_row([], |r| r.get(0))
            .unwrap_or(0);

        type BindingRow = (String, String, String, String, bool);
        let mut bindings_by_root: HashMap<String, Vec<BindingRow>> = HashMap::new();
        {
            let mut bstmt = self.conn.prepare_cached(
                "SELECT si.home_track_id, si.source, si.source_track_id,
                        COALESCE(sb.access, 'full'), COALESCE(sb.quality, 'lossless'),
                        COALESCE(sb.evidence_json, '{}')
                 FROM source_identities si
                 LEFT JOIN source_bindings sb ON sb.identity_id = si.id
                 ORDER BY si.import_seq ASC, si.id ASC",
            )?;
            let brows = bstmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            })?;
            for (home_id, src, sid, acc, qual, ev_raw) in brows.flatten() {
                let root = Self::resolve_from_map(&merged_map, &home_id);
                let has_sidecar_lrc = ev_raw.contains("\"hasSidecarLrc\":true");
                let list = bindings_by_root.entry(root).or_default();
                if !list.iter().any(|(s, id, _, _, _)| s == &src && id == &sid) {
                    list.push((src, sid, acc, qual, has_sidecar_lrc));
                }
            }
        }

        let mut stmt = self.conn.prepare_cached(
            "SELECT t.id, t.title, t.artists_json, t.album_json, t.duration_ms, t.cover_url
             FROM tracks t
             WHERE t.merged_into IS NULL
             ORDER BY t.updated_at DESC
             LIMIT 5000",
        )?;

        let rows = stmt.query_map([], |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let artists_raw: String = row.get(2)?;
            let album_raw: String = row.get(3)?;
            let duration_ms: Option<i64> = row.get(4)?;
            let cover_url: String = row.get(5)?;
            Ok((id, title, artists_raw, album_raw, duration_ms, cover_url))
        })?;

        let mut frontend_id_by_canon: HashMap<String, String> = HashMap::new();
        let mut tracks_out = Vec::new();
        for item in rows.flatten() {
            let (canon_id, title, artists_raw, album_raw, duration_ms, cover_url) = item;
            let Some(raw_bindings) = bindings_by_root.get(&canon_id) else {
                continue;
            };
            if raw_bindings.is_empty() {
                continue;
            }

            let artists_dto: Vec<ArtistDto> =
                serde_json::from_str(&artists_raw).unwrap_or_default();
            let artists: Vec<String> = artists_dto.into_iter().map(|a| a.name).collect();
            let album_title = serde_json::from_str::<AlbumDto>(&album_raw)
                .map(|a| a.title)
                .unwrap_or_default();

            let mut bindings = Vec::with_capacity(raw_bindings.len());
            let mut primary_hw_cid: Option<&str> = None;
            let mut primary_ncm_cid: Option<&str> = None;
            let mut primary_local_cid: Option<&str> = None;
            let mut primary_webdav_cid: Option<&str> = None;
            let mut any_sidecar_lrc = false;
            let mut ncm_is_vip = false;

            for (src, sid, acc, qual, has_lrc) in raw_bindings {
                if *has_lrc {
                    any_sidecar_lrc = true;
                }
                if src == "huawei" && primary_hw_cid.is_none() {
                    primary_hw_cid = Some(sid.as_str());
                } else if src == "netease" && primary_ncm_cid.is_none() {
                    primary_ncm_cid = Some(sid.as_str());
                    if acc == "preview" {
                        ncm_is_vip = true;
                    }
                } else if src == "local" && primary_local_cid.is_none() {
                    primary_local_cid = Some(sid.as_str());
                } else if src == "webdav" && primary_webdav_cid.is_none() {
                    primary_webdav_cid = Some(sid.as_str());
                }
                bindings.push(json!({
                    "source": src,
                    "sourceTrackId": sid,
                    "access": acc,
                    "quality": qual,
                    "formatLabel": if src == "webdav" {
                        if qual == "hires" { "WebDAV Hi-Res" } else if qual == "lossless" { "WebDAV 无损" } else { "WebDAV 音频" }
                    } else if src == "local" {
                        if qual == "hires" { "本地 Hi-Res" } else if qual == "lossless" { "本地无损" } else { "本地音频" }
                    } else if src == "netease" && acc == "preview" {
                        "网易云 VIP · 自动回退"
                    } else if qual == "hires" {
                        "Hi-Res"
                    } else if qual == "lossless" {
                        "SQ 无损"
                    } else {
                        "320k MP3"
                    }
                }));
            }

            let (frontend_id, primary_sid, primary_source) = if let Some(cid) = primary_hw_cid {
                (format!("hw_{cid}"), cid.to_string(), "huawei")
            } else if let Some(cid) = primary_ncm_cid {
                (format!("ncm_{cid}"), cid.to_string(), "netease")
            } else if let Some(cid) = primary_webdav_cid {
                (format!("webdav_{canon_id}"), cid.to_string(), "webdav")
            } else if let Some(cid) = primary_local_cid {
                (format!("local_{cid}"), cid.to_string(), "local")
            } else {
                (canon_id.clone(), String::new(), "huawei")
            };

            frontend_id_by_canon.insert(canon_id.clone(), frontend_id.clone());

            tracks_out.push(json!({
                "id": frontend_id,
                "canonicalId": canon_id,
                "source": primary_source,
                "sourceTrackId": primary_sid,
                "title": title,
                "artists": if artists.is_empty() { vec!["未知艺人".to_string()] } else { artists },
                "album": album_title,
                "durationSeconds": duration_ms.unwrap_or(225_000) / 1000,
                "coverUrl": cover_url,
                "isVip": primary_source == "netease" && ncm_is_vip,
                "hasSidecarLrc": any_sidecar_lrc,
                "isFavorite": fav_set.contains(&canon_id),
                "bindings": bindings,
            }));
        }

        let mut tracks_by_playlist: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut pt_stmt = self.conn.prepare_cached(
                "SELECT playlist_id, track_id FROM playlist_tracks ORDER BY playlist_id ASC, position ASC",
            )?;
            let pt_rows = pt_stmt.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            for (pid, raw_tid) in pt_rows.flatten() {
                let root = Self::resolve_from_map(&merged_map, &raw_tid);
                let resolved_fid = frontend_id_by_canon
                    .get(&root)
                    .cloned()
                    .or_else(|| {
                        bindings_by_root.get(&root).and_then(|bs| {
                            bs.iter()
                                .find(|(s, _, _, _, _)| s == "huawei")
                                .map(|(_, id, _, _, _)| format!("hw_{id}"))
                                .or_else(|| {
                                    bs.iter()
                                        .find(|(s, _, _, _, _)| s == "netease")
                                        .map(|(_, id, _, _, _)| format!("ncm_{id}"))
                                })
                                .or_else(|| {
                                    bs.iter()
                                        .find(|(s, _, _, _, _)| s == "webdav")
                                        .map(|_| format!("webdav_{root}"))
                                })
                                .or_else(|| {
                                    bs.iter()
                                        .find(|(s, _, _, _, _)| s == "local")
                                        .map(|(_, id, _, _, _)| format!("local_{id}"))
                                })
                        })
                    })
                    .unwrap_or(root);
                let list = tracks_by_playlist.entry(pid).or_default();
                if !list.contains(&resolved_fid) {
                    list.push(resolved_fid);
                }
            }
        }

        let mut pl_stmt = self.conn.prepare_cached(
            "SELECT id, kind, source, source_playlist_id, name, description, cover_url, track_count
             FROM playlists
             WHERE profile_id = ?1
             ORDER BY updated_at DESC",
        )?;
        let pl_rows = pl_stmt.query_map(params![DEFAULT_PROFILE], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, i64>(7)?,
            ))
        })?;

        let mut playlists_out = Vec::new();
        for (pid, kind, src, src_pid, name, desc, cover, tcount) in pl_rows.flatten() {
            let tids = tracks_by_playlist.remove(&pid).unwrap_or_default();
            playlists_out.push(json!({
                "id": pid,
                "kind": kind,
                "source": src,
                "sourcePlaylistId": src_pid,
                "name": name,
                "description": desc,
                "coverUrl": cover,
                "trackCount": tcount.max(tids.len() as i64),
                "trackIds": tids,
            }));
        }

        Ok(json!({
            "ok": true,
            "tableCount": self.table_count().unwrap_or(23),
            "dbPath": Self::default_db_path().to_string_lossy(),
            "totalTrackCount": total_track_count,
            "tracks": tracks_out,
            "playlists": playlists_out,
        }))
    }
}
