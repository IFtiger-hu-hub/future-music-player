pub mod bridge;
pub mod bridge_server;
pub mod cache;
pub mod commands;
pub mod cover_cache;
pub mod db;
pub mod huawei;
pub mod local_scanner;
pub mod lyrics;
pub mod matcher;
pub mod platform_linux;
pub mod plugin_host;
pub mod tray;

#[cfg(test)]
mod tests;

use tauri::Manager;

pub use commands::{AppRuntimeState, HuaweiAuthPreview, HuaweiAuthSuccessPayload};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .manage(AppRuntimeState::default())
        .setup(|app| {
            let _ = db::with_shared_db(|_| Ok(()));
            bridge_server::spawn_embedded_bridge_server();
            platform_linux::configure_webkit_low_memory();
            tray::setup_system_tray(app)?;
            Ok(())
        })
        .on_window_event(tray::handle_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::huawei_cmds::get_bridge_port,
            commands::huawei_cmds::get_huawei_status,
            commands::huawei_cmds::logout_huawei_session,
            commands::huawei_cmds::resolve_huawei_track,
            commands::huawei_cmds::sync_huawei_library,
            commands::huawei_cmds::search_huawei_catalog,
            commands::huawei_cmds::fetch_huawei_recommendations,
            commands::huawei_cmds::fetch_huawei_playlist_detail,
            commands::huawei_cmds::get_huawei_auth_contract,
            commands::huawei_cmds::start_huawei_webview_login,
            commands::huawei_cmds::submit_huawei_callback_url,
            commands::huawei_cmds::sync_huawei_assets_live,
            commands::netease_cmds::get_netease_status,
            commands::netease_cmds::sync_netease_library,
            commands::netease_cmds::logout_netease_session,
            commands::netease_cmds::search_netease_catalog,
            commands::netease_cmds::fetch_netease_recommendations,
            commands::netease_cmds::fetch_netease_playlist_detail,
            commands::netease_cmds::resolve_netease_track,
            commands::netease_cmds::create_netease_qr,
            commands::netease_cmds::poll_netease_qr,
            commands::webdav_cmds::get_webdav_status,
            commands::webdav_cmds::sync_webdav_library,
            commands::webdav_cmds::resolve_webdav_track,
            commands::webdav_cmds::logout_webdav_session,
            commands::library_cmds::parse_lyric_document,
            commands::library_cmds::scan_music_folder,
            commands::library_cmds::resolve_local_track,
            commands::library_cmds::get_library_snapshot,
            commands::library_cmds::save_local_playlist,
            commands::library_cmds::rename_local_playlist,
            commands::library_cmds::delete_local_playlist,
            commands::library_cmds::set_favorite_track,
            commands::library_cmds::fetch_cover_data_url,
            commands::window_cmds::set_desktop_lyric_open,
            commands::window_cmds::set_desktop_lyric_locked,
            commands::window_cmds::start_desktop_lyric_dragging,
            commands::window_cmds::set_main_window_fullscreen
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
