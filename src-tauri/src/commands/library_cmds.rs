use crate::{bridge_server, cover_cache, db, huawei, local_scanner, lyrics};
use serde::Deserialize;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePlaylistArgs {
    pub id: String,
    pub name: String,
    pub description: String,
    pub track_ids: Vec<String>,
}

#[tauri::command]
pub async fn parse_lyric_document(
    raw: String,
    format: String,
) -> Result<Vec<lyrics::LyricLine>, String> {
    tauri::async_runtime::spawn_blocking(move || match format.to_ascii_lowercase().as_str() {
        "hmrc" => Ok(lyrics::parse_hmrc(&raw)),
        "ttml" => lyrics::parse_ttml(&raw),
        "yrc" => Ok(lyrics::parse_netease_yrc(&raw)),
        _ => Ok(lyrics::parse_lrc(&raw)),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scan_music_folder(
    app: AppHandle,
    folder_path: String,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let resolved_dir = bridge_server::expand_local_scan_dir(&folder_path);
        bridge_server::register_local_allowed_root(&resolved_dir);

        let known_cache = db::with_shared_db(|db| {
            db.load_local_incremental_cache()
                .map_err(|e| e.to_string())
        })
        .unwrap_or_default();

        let summary = local_scanner::scan_local_directory_incremental(
            &resolved_dir,
            &known_cache,
            |progress| {
                let _ = app.emit("local-scan-progress", &progress);
            },
        )?;

        let now_ms = (huawei::now_epoch_secs() * 1000) as i64;
        db::with_shared_db(|db| {
            db.persist_local_tracks_incremental(
                &summary.imported_tracks,
                &summary.stat_digests,
                &summary.tracks_with_sidecar_lrc,
                now_ms,
            )
            .map_err(|e| e.to_string())
        })?;

        let mut hydrated_sidecars = 0usize;
        let mut tracks_json = Vec::with_capacity(summary.imported_tracks.len());
        for t in &summary.imported_tracks {
            let mut val = serde_json::to_value(t).unwrap_or_else(|_| serde_json::json!({}));
            if hydrated_sidecars < 128 && summary.tracks_with_sidecar_lrc.contains(&t.source_track_id) {
                let parsed = local_scanner::load_sidecar_or_embedded_lyrics(
                    std::path::Path::new(&t.source_track_id),
                );
                if !parsed.is_empty() {
                    hydrated_sidecars += 1;
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert(
                            "lyrics".into(),
                            serde_json::json!(crate::bridge::to_frontend_lyrics(parsed)),
                        );
                    }
                }
            }
            tracks_json.push(val);
        }

        Ok(serde_json::json!({
            "scanned_files": summary.scanned_files,
            "skipped_files": summary.skipped_files,
            "sidecar_lyrics_found": summary.sidecar_lyrics_found,
            "cached_hits": summary.cached_hits,
            "imported_tracks": tracks_json,
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn resolve_local_track(params: serde_json::Value) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || bridge_server::handle_local_resolve(&params))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_library_snapshot() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        db::with_shared_db(|db| db.load_runtime_snapshot().map_err(|e| e.to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_local_playlist(args: SavePlaylistArgs) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let now_ms = (huawei::now_epoch_secs() * 1000) as i64;
        db::with_shared_db(|db| {
            db.upsert_local_playlist(
                &args.id,
                &args.name,
                &args.description,
                &args.track_ids,
                now_ms,
            )
            .map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn rename_local_playlist(
    id: String,
    name: String,
    description: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let now_ms = (huawei::now_epoch_secs() * 1000) as i64;
        db::with_shared_db(|db| {
            db.rename_local_playlist(&id, name.trim(), &description, now_ms)
                .map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_local_playlist(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        db::with_shared_db(|db| db.delete_local_playlist(&id).map_err(|e| e.to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_favorite_track(track_id: String, is_favorite: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let now_ms = (huawei::now_epoch_secs() * 1000) as i64;
        db::with_shared_db(|db| {
            db.set_favorite(&track_id, is_favorite, now_ms)
                .map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn fetch_cover_data_url(url: String) -> Result<String, String> {
    cover_cache::fetch_and_cache_cover_data_url(url).await
}
