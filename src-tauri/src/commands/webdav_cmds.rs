use crate::bridge_server;

#[tauri::command]
pub async fn get_webdav_status() -> Result<serde_json::Value, String> {
    let sess_opt = tauri::async_runtime::spawn_blocking(bridge_server::load_webdav_session)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(sess) = sess_opt {
        return Ok(serde_json::json!({
            "loggedIn": true,
            "endpoint": sess.endpoint,
            "username": sess.username,
            "trackCount": sess.track_count,
        }));
    }
    Ok(serde_json::json!({ "loggedIn": false }))
}

#[tauri::command]
pub async fn sync_webdav_library(params: serde_json::Value) -> Result<serde_json::Value, String> {
    bridge_server::handle_webdav_sync(&params).await
}

#[tauri::command]
pub async fn resolve_webdav_track(params: serde_json::Value) -> Result<serde_json::Value, String> {
    bridge_server::handle_webdav_resolve(&params).await
}

#[tauri::command]
pub async fn logout_webdav_session() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(bridge_server::clear_webdav_session)
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "ok": true }))
}
