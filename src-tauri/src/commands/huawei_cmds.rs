use crate::commands::{AppRuntimeState, HuaweiAuthPreview, HuaweiAuthSuccessPayload};
use crate::{bridge_server, huawei};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use url::Url;

#[tauri::command]
pub fn get_bridge_port() -> u16 {
    bridge_server::active_bridge_port()
}

#[tauri::command]
pub async fn get_huawei_status(
    state: State<'_, AppRuntimeState>,
) -> Result<serde_json::Value, String> {
    let sess_opt = tauri::async_runtime::spawn_blocking(bridge_server::load_persisted_session)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(sess) = sess_opt {
        if bridge_server::is_huawei_session_expired(&sess) {
            if let Ok(mut guard) = state.active_session.lock() {
                *guard = None;
            }
            return Ok(serde_json::json!({ "loggedIn": false, "expired": true }));
        }
        if let Ok(mut guard) = state.active_session.lock() {
            *guard = Some(sess.clone());
        }
        return Ok(serde_json::json!({
            "loggedIn": true,
            "snsUserID": sess.sns_user_id,
            "snsUserId": sess.sns_user_id,
            "expireTime": sess.expire_time,
        }));
    }
    if let Ok(mut guard) = state.active_session.lock() {
        *guard = None;
    }
    Ok(serde_json::json!({ "loggedIn": false }))
}

#[tauri::command]
pub async fn logout_huawei_session(
    state: State<'_, AppRuntimeState>,
) -> Result<serde_json::Value, String> {
    if let Ok(mut guard) = state.active_session.lock() {
        *guard = None;
    }
    tauri::async_runtime::spawn_blocking(bridge_server::clear_persisted_session)
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
pub async fn resolve_huawei_track(params: serde_json::Value) -> Result<serde_json::Value, String> {
    let sess = tauri::async_runtime::spawn_blocking(bridge_server::load_persisted_session)
        .await
        .map_err(|e| e.to_string())?;
    bridge_server::handle_resolve(sess.as_ref(), &params).await
}

#[tauri::command]
pub async fn sync_huawei_library() -> Result<serde_json::Value, String> {
    let sess_opt = tauri::async_runtime::spawn_blocking(bridge_server::load_persisted_session)
        .await
        .map_err(|e| e.to_string())?;
    let Some(sess) = sess_opt else {
        return Err("not logged in".into());
    };
    bridge_server::handle_sync(&sess).await
}

#[tauri::command]
pub async fn search_huawei_catalog(query: String) -> Result<serde_json::Value, String> {
    bridge_server::handle_search(&query).await
}

#[tauri::command]
pub async fn fetch_huawei_recommendations(query: String) -> Result<serde_json::Value, String> {
    bridge_server::handle_recommendations(&query).await
}

#[tauri::command]
pub async fn fetch_huawei_playlist_detail(
    playlist_id: String,
) -> Result<serde_json::Value, String> {
    bridge_server::handle_playlist_detail(&playlist_id).await
}

#[tauri::command]
pub fn get_huawei_auth_contract(state: State<'_, AppRuntimeState>) -> HuaweiAuthPreview {
    let attempt = huawei::AuthAttempt::new(huawei::now_epoch_secs());
    let auth_url = attempt.authorize_url();
    if let Ok(mut guard) = state.active_attempt.lock() {
        *guard = Some(attempt);
    }
    let digest = huawei::build_music_digest_header("demo_music_token", &huawei::now_iso8601_utc())
        .unwrap_or_default();
    HuaweiAuthPreview {
        authorize_url: auth_url,
        redirect_uri: huawei::REDIRECT_URI.into(),
        client_id: huawei::CLIENT_ID.into(),
        pkce_method: "S256".into(),
        music_endpoint: huawei::MUSIC_ENDPOINT.into(),
        digest_preview: digest,
    }
}

/// Opens a disposable controlled Tauri WebviewWindow pointing at the official Huawei OAuth2 PKCE page,
/// enforces `is_allowed_login_url`, intercepts `hms://redirect_uri?code=...&state=...` without
/// registering a global OS scheme, and exchanges the code for a real `loginex` music session.
#[tauri::command]
pub async fn start_huawei_webview_login(
    app: AppHandle,
    state: State<'_, AppRuntimeState>,
) -> Result<String, String> {
    let attempt = huawei::AuthAttempt::new(huawei::now_epoch_secs());
    let auth_url_str = attempt.authorize_url();
    if let Ok(mut guard) = state.active_attempt.lock() {
        *guard = Some(attempt);
    }

    if let Some(existing) = app.get_webview_window("huawei-oauth") {
        let _ = existing.close();
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    }

    let parsed_url = Url::parse(&auth_url_str).map_err(|e| e.to_string())?;
    let app_for_nav = app.clone();

    WebviewWindowBuilder::new(&app, "huawei-oauth", WebviewUrl::External(parsed_url))
        .title("华为账号安全登录 · Future Music 受控会话窗口")
        .inner_size(520.0, 680.0)
        .resizable(true)
        .center()
        .on_navigation(move |nav_url| {
            let raw = nav_url.as_str().to_string();

            if huawei::is_callback_url(&raw) {
                let app_handle = app_for_nav.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(win) = app_handle.get_webview_window("huawei-oauth") {
                        let _ = win.close();
                    }
                    let _ = complete_huawei_callback_internal(&app_handle, &raw).await;
                });
                return false;
            }

            huawei::is_allowed_login_url(&raw)
        })
        .build()
        .map_err(|e| format!("无法创建受控登录窗口: {e}"))?;

    Ok(auth_url_str)
}

#[tauri::command]
pub async fn submit_huawei_callback_url(
    app: AppHandle,
    callback_url: String,
) -> Result<HuaweiAuthSuccessPayload, String> {
    complete_huawei_callback_internal(&app, &callback_url).await
}

pub async fn complete_huawei_callback_internal(
    app: &AppHandle,
    raw_callback: &str,
) -> Result<HuaweiAuthSuccessPayload, String> {
    let state: State<'_, AppRuntimeState> = app.state();
    let mut attempt = {
        let mut guard = state
            .active_attempt
            .lock()
            .map_err(|_| "attempt lock poisoned".to_string())?;
        let Some(ref mut pending) = *guard else {
            let err_msg = "当前没有进行中的登录会话，请重新发起华为登录".to_string();
            let _ = app.emit("huawei-auth-error", &err_msg);
            return Err(err_msg);
        };
        if let Err(e) = pending.accept(raw_callback, huawei::now_epoch_secs()) {
            let _ = app.emit("huawei-auth-error", &e);
            return Err(e);
        }
        guard.take().expect("attempt checked above")
    };

    match huawei::exchange_code_for_music_session(&mut attempt).await {
        Ok(session) => {
            bridge_server::save_persisted_session(&session);
            let payload = HuaweiAuthSuccessPayload {
                sns_user_id: session.sns_user_id.clone(),
                account_key: session.account_key(),
                expire_time: session.expire_time.clone(),
            };
            if let Ok(mut s_guard) = state.active_session.lock() {
                *s_guard = Some(session);
            }
            let _ = app.emit("huawei-auth-success", &payload);
            Ok(payload)
        }
        Err(e) => {
            let _ = app.emit("huawei-auth-error", &e);
            Err(e)
        }
    }
}

#[tauri::command]
pub async fn sync_huawei_assets_live(
    state: State<'_, AppRuntimeState>,
) -> Result<huawei::HuaweiSyncSnapshot, String> {
    let session_opt = {
        let guard = state
            .active_session
            .lock()
            .map_err(|_| "session lock poisoned".to_string())?;
        guard.clone()
    }
    .or_else(bridge_server::load_persisted_session);
    let Some(session) = session_opt else {
        return Err("尚未登录华为音乐会话，请先打开华为登录窗口完成扫码授权".into());
    };
    huawei::fetch_huawei_account_assets(&session).await
}
