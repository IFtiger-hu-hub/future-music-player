#[cfg(target_os = "linux")]
#[repr(C)]
struct GList {
    data: *mut std::ffi::c_void,
    next: *mut GList,
    prev: *mut GList,
}

#[cfg(target_os = "linux")]
extern "C" {
    fn webkit_web_context_get_default() -> *mut std::ffi::c_void;
    fn webkit_web_context_set_cache_model(context: *mut std::ffi::c_void, cache_model: i32);
    fn webkit_web_view_get_type() -> usize;
    fn webkit_web_view_get_settings(webview: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
    fn webkit_settings_set_hardware_acceleration_policy(
        settings: *mut std::ffi::c_void,
        policy: i32,
    );
    fn webkit_settings_set_enable_2d_canvas_acceleration(
        settings: *mut std::ffi::c_void,
        enabled: i32,
    );
    fn webkit_settings_set_enable_webgl(settings: *mut std::ffi::c_void, enabled: i32);
    fn webkit_settings_set_enable_smooth_scrolling(settings: *mut std::ffi::c_void, enabled: i32);
    fn webkit_settings_set_enable_page_cache(settings: *mut std::ffi::c_void, enabled: i32);
    fn gtk_window_list_toplevels() -> *mut GList;
    fn gtk_container_get_type() -> usize;
    fn gtk_container_get_children(container: *mut std::ffi::c_void) -> *mut GList;
    fn g_type_check_instance_is_a(instance: *mut std::ffi::c_void, iface_type: usize) -> i32;
    fn g_list_free(list: *mut GList);
}

#[cfg(target_os = "linux")]
unsafe fn enable_hw_accel_on_widget_tree(widget: *mut std::ffi::c_void) {
    if widget.is_null() {
        return;
    }
    let webview_type = webkit_web_view_get_type();
    if g_type_check_instance_is_a(widget, webview_type) != 0 {
        let settings = webkit_web_view_get_settings(widget);
        if !settings.is_null() {
            // 1 = WEBKIT_HARDWARE_ACCELERATION_POLICY_ALWAYS
            webkit_settings_set_hardware_acceleration_policy(settings, 1);
            webkit_settings_set_enable_2d_canvas_acceleration(settings, 1);
            webkit_settings_set_enable_webgl(settings, 1);
            webkit_settings_set_enable_smooth_scrolling(settings, 1);
            webkit_settings_set_enable_page_cache(settings, 1);
        }
        return;
    }

    let container_type = gtk_container_get_type();
    if g_type_check_instance_is_a(widget, container_type) != 0 {
        let children = gtk_container_get_children(widget);
        let mut node = children;
        while !node.is_null() {
            enable_hw_accel_on_widget_tree((*node).data);
            node = (*node).next;
        }
        if !children.is_null() {
            g_list_free(children);
        }
    }
}

#[cfg(target_os = "linux")]
pub fn enable_webkit_hardware_acceleration_all_windows() {
    unsafe {
        let toplevels = gtk_window_list_toplevels();
        let mut node = toplevels;
        while !node.is_null() {
            enable_hw_accel_on_widget_tree((*node).data);
            node = (*node).next;
        }
        if !toplevels.is_null() {
            g_list_free(toplevels);
        }
    }
}

#[cfg(not(target_os = "linux"))]
pub fn enable_webkit_hardware_acceleration_all_windows() {}

#[cfg(target_os = "linux")]
pub fn configure_webkit_low_memory() {
    unsafe {
        let ctx = webkit_web_context_get_default();
        if !ctx.is_null() {
            // 2 = WEBKIT_CACHE_MODEL_DOCUMENT_BROWSER (keeps active GPU tiles & cover bitmaps)
            webkit_web_context_set_cache_model(ctx, 2);
        }
        enable_webkit_hardware_acceleration_all_windows();
    }
}

#[cfg(not(target_os = "linux"))]
pub fn configure_webkit_low_memory() {}
