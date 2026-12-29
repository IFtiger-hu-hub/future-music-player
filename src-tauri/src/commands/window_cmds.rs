use crate::platform_linux::enable_webkit_hardware_acceleration_all_windows;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
pub async fn set_desktop_lyric_open(
    app: AppHandle,
    open: bool,
    locked: bool,
) -> Result<(), String> {
    if open {
        if let Some(win) = app.get_webview_window("desktop-lyric") {
            let _ = win.show();
            let _ = win.set_always_on_top(true);
            let _ = win.set_ignore_cursor_events(locked);
            return Ok(());
        }

        let win = WebviewWindowBuilder::new(
            &app,
            "desktop-lyric",
            WebviewUrl::App("index.html?window=desktop-lyric".into()),
        )
        .title("Future Music 桌面歌词")
        .inner_size(860.0, 176.0)
        .min_inner_size(460.0, 130.0)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .build()
        .map_err(|e| format!("无法创建系统级桌面歌词窗口: {e}"))?;

        if let Ok(Some(monitor)) = win.primary_monitor() {
            let screen_pos = monitor.position();
            let screen_size = monitor.size();
            let scale = monitor.scale_factor();
            let win_w = (860.0 * scale) as i32;
            let win_h = (176.0 * scale) as i32;
            let x = screen_pos.x + ((screen_size.width as i32 - win_w) / 2).max(0);
            let y =
                screen_pos.y + (screen_size.height as i32 - win_h - (68.0 * scale) as i32).max(0);
            let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
        }

        let _ = win.show();
        let _ = win.set_always_on_top(true);
        let _ = win.set_ignore_cursor_events(locked);
        enable_webkit_hardware_acceleration_all_windows();
    } else if let Some(win) = app.get_webview_window("desktop-lyric") {
        let _ = win.close();
    }
    Ok(())
}

#[tauri::command]
pub fn set_desktop_lyric_locked(app: AppHandle, locked: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("desktop-lyric") {
        let _ = win.set_ignore_cursor_events(locked);
    }
    let _ = app.emit("desktop-lyric-lock-changed", locked);
    Ok(())
}

#[tauri::command]
pub fn start_desktop_lyric_dragging(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("desktop-lyric") {
        win.start_dragging().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn set_main_window_fullscreen(app: AppHandle, fullscreen: bool) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("main") {
        win.set_fullscreen(fullscreen).map_err(|e| e.to_string())?;
        enable_webkit_hardware_acceleration_all_windows();
        return win.is_fullscreen().map_err(|e| e.to_string());
    }
    Ok(fullscreen)
}
