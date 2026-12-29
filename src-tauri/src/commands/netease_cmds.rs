use crate::bridge_server;

#[tauri::command]
pub async fn get_netease_status() -> Result<serde_json::Value, String> {
    let sess_opt = tauri::async_runtime::spawn_blocking(bridge_server::load_netease_session)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(sess) = sess_opt {
        return Ok(serde_json::json!({
            "loggedIn": true,
            "guestMode": sess.cookie.trim().is_empty(),
            "uid": sess.uid,
            "nickname": sess.nickname,
            "avatarUrl": sess.avatar_url,
            "hasCookie": !sess.cookie.trim().is_empty(),
        }));
    }
    Ok(serde_json::json!({
        "loggedIn": false,
        "guestMode": true,
    }))
}

#[tauri::command]
pub async fn sync_netease_library(params: serde_json::Value) -> Result<serde_json::Value, String> {
    bridge_server::handle_netease_sync(&params).await
}

#[tauri::command]
pub async fn logout_netease_session() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(bridge_server::clear_netease_session)
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
pub async fn search_netease_catalog(query: String) -> Result<serde_json::Value, String> {
    bridge_server::handle_netease_search(&query).await
}

#[tauri::command]
pub async fn fetch_netease_recommendations() -> Result<serde_json::Value, String> {
    bridge_server::handle_netease_recommendations().await
}

#[tauri::command]
pub async fn fetch_netease_playlist_detail(
    playlist_id: String,
) -> Result<serde_json::Value, String> {
    bridge_server::handle_netease_playlist_detail(&playlist_id).await
}

#[tauri::command]
pub async fn resolve_netease_track(params: serde_json::Value) -> Result<serde_json::Value, String> {
    bridge_server::handle_netease_resolve(&params).await
}

#[tauri::command]
pub async fn create_netease_qr() -> Result<serde_json::Value, String> {
    bridge_server::handle_netease_qr_create().await
}

#[tauri::command]
pub async fn poll_netease_qr(params: serde_json::Value) -> Result<serde_json::Value, String> {
    bridge_server::handle_netease_qr_poll(&params).await
}
