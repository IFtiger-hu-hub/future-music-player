use crate::bridge::huawei_api::{
    handle_huawei_favorite, handle_playlist_detail, handle_recommendations, handle_resolve,
    handle_search, handle_sync,
};
use crate::bridge::netease_api::{
    handle_netease_playlist_detail, handle_netease_qr_create, handle_netease_qr_poll,
    handle_netease_recommendations, handle_netease_resolve, handle_netease_search,
    handle_netease_sync,
};
use crate::bridge::streaming::{
    handle_local_resolve, is_allowed_origin, proxy_huawei_stream, proxy_webdav_stream, send_json,
    serve_local_file_stream,
};
use crate::bridge::vault::{
    clear_netease_session, clear_persisted_session, clear_webdav_session, expand_local_scan_dir,
    is_huawei_session_expired, load_netease_session, load_persisted_session, load_webdav_session,
    register_local_allowed_root,
};
use crate::bridge::webdav_api::{handle_webdav_resolve, handle_webdav_sync};
use crate::bridge::{active_bridge_port, set_active_bridge_port, url_encode_param, BRIDGE_PORT};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use url::Url;

const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_REQUEST_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_CONCURRENT_CONNS: usize = 64;

static ACTIVE_CONNS: AtomicUsize = AtomicUsize::new(0);

struct ConnGuard;
impl Drop for ConnGuard {
    fn drop(&mut self) {
        ACTIVE_CONNS.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Reads the full HTTP request headers AND bounded `Content-Length` body across TCP packets,
/// avoiding upfront oversized buffer allocations before payload bytes arrive.
fn read_full_http_request(stream: &mut TcpStream) -> Option<(String, String)> {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let mut data = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let header_end_idx;
    let mut scan_from = 0usize;

    loop {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        data.extend_from_slice(&chunk[..n]);
        if let Some(rel) = data[scan_from..].windows(4).position(|w| w == b"\r\n\r\n") {
            header_end_idx = scan_from + rel;
            break;
        }
        scan_from = data.len().saturating_sub(3);
        if data.len() > MAX_HEADER_BYTES {
            return None;
        }
    }

    let header_str = String::from_utf8_lossy(&data[..header_end_idx]).to_string();
    let mut content_length = 0usize;
    for line in header_str.lines() {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                let parsed = v.trim().parse::<usize>().ok()?;
                if parsed > MAX_REQUEST_BODY_BYTES {
                    return None;
                }
                content_length = parsed;
            }
        }
    }

    let body_start = header_end_idx + 4;
    let total_needed = body_start.checked_add(content_length)?;
    if total_needed > data.len() {
        data.reserve((total_needed - data.len()).min(65536));
    }
    while data.len() < total_needed {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            break;
        }
        if data.len().saturating_add(n) > body_start + MAX_REQUEST_BODY_BYTES + 4096 {
            return None;
        }
        data.extend_from_slice(&chunk[..n]);
    }

    let body_end = total_needed.min(data.len());
    let body_str = String::from_utf8_lossy(&data[body_start..body_end]).to_string();
    Some((header_str, body_str))
}

fn handle_client(mut stream: TcpStream) {
    let _guard = ConnGuard;
    let Some((header_part, body_part)) = read_full_http_request(&mut stream) else {
        return;
    };

    let mut lines = header_part.lines();
    let first_line = lines.next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let full_path = parts.next().unwrap_or("/");

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let origin_opt = headers.get("origin").map(|s| s.as_str());
    if let Some(o) = origin_opt {
        if !is_allowed_origin(o) {
            send_json(
                stream,
                403,
                &json!({ "ok": false, "error": "origin forbidden" }),
                None,
            );
            return;
        }
    }

    if method == "OPTIONS" {
        send_json(stream, 200, &json!({ "ok": true }), origin_opt);
        return;
    }

    let parsed_url = Url::parse(&format!("http://127.0.0.1{}", full_path))
        .unwrap_or_else(|_| Url::parse("http://127.0.0.1/").unwrap());
    let pathname = parsed_url.path();
    let query_map: HashMap<String, String> = parsed_url.query_pairs().into_owned().collect();

    match (method, pathname) {
        ("GET", "/api/huawei/status") => {
            if let Some(sess) = load_persisted_session() {
                if is_huawei_session_expired(&sess) {
                    send_json(
                        stream,
                        200,
                        &json!({ "loggedIn": false, "expired": true }),
                        origin_opt,
                    );
                } else {
                    send_json(
                        stream,
                        200,
                        &json!({
                            "loggedIn": true,
                            "snsUserID": sess.sns_user_id,
                            "snsUserId": sess.sns_user_id,
                            "expireTime": sess.expire_time,
                        }),
                        origin_opt,
                    );
                }
            } else {
                send_json(stream, 200, &json!({ "loggedIn": false }), origin_opt);
            }
        }
        ("POST", "/api/huawei/logout") => {
            clear_persisted_session();
            send_json(stream, 200, &json!({ "ok": true }), origin_opt);
        }
        ("POST", "/api/huawei/sync") => {
            let Some(sess) = load_persisted_session() else {
                send_json(
                    stream,
                    401,
                    &json!({ "ok": false, "error": "not logged in" }),
                    origin_opt,
                );
                return;
            };
            match tauri::async_runtime::block_on(handle_sync(&sess)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => {
                    let status = if e.contains("过期") || e.contains("授权") {
                        401
                    } else {
                        500
                    };
                    send_json(
                        stream,
                        status,
                        &json!({ "ok": false, "error": e }),
                        origin_opt,
                    );
                }
            }
        }
        ("POST", "/api/huawei/resolve") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let sess = load_persisted_session();
            match tauri::async_runtime::block_on(handle_resolve(sess.as_ref(), &body_json)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => {
                    let status = if e.contains("尚未登录") || e.contains("过期") {
                        401
                    } else {
                        404
                    };
                    send_json(
                        stream,
                        status,
                        &json!({ "ok": false, "error": e }),
                        origin_opt,
                    );
                }
            }
        }
        ("POST", "/api/huawei/search") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let q = body_json.get("query").and_then(|v| v.as_str()).unwrap_or("");
            match tauri::async_runtime::block_on(handle_search(q)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/huawei/recommendations") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let q = body_json.get("query").and_then(|v| v.as_str()).unwrap_or("");
            match tauri::async_runtime::block_on(handle_recommendations(q)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/huawei/playlist/detail") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let pid = body_json
                .get("playlistId")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            match tauri::async_runtime::block_on(handle_playlist_detail(pid)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/huawei/favorite") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let cid = body_json
                .get("contentCode")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let fav = body_json
                .get("favorite")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            if cid.is_empty() {
                send_json(
                    stream,
                    400,
                    &json!({ "ok": false, "error": "missing contentCode" }),
                    origin_opt,
                );
                return;
            }
            let payload = handle_huawei_favorite(cid, fav);
            send_json(stream, 200, &payload, origin_opt);
        }
        ("GET", "/api/netease/status") => {
            if let Some(sess) = load_netease_session() {
                send_json(
                    stream,
                    200,
                    &json!({
                        "loggedIn": true,
                        "guestMode": sess.cookie.trim().is_empty(),
                        "uid": sess.uid,
                        "nickname": sess.nickname,
                        "avatarUrl": sess.avatar_url,
                        "hasCookie": !sess.cookie.trim().is_empty(),
                    }),
                    origin_opt,
                );
            } else {
                send_json(
                    stream,
                    200,
                    &json!({ "loggedIn": false, "guestMode": true }),
                    origin_opt,
                );
            }
        }
        ("POST", "/api/netease/sync") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            match tauri::async_runtime::block_on(handle_netease_sync(&body_json)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 400, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/netease/qr/create") => {
            match tauri::async_runtime::block_on(handle_netease_qr_create()) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/netease/qr/poll") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            match tauri::async_runtime::block_on(handle_netease_qr_poll(&body_json)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/netease/logout") => {
            clear_netease_session();
            send_json(stream, 200, &json!({ "ok": true }), origin_opt);
        }
        ("POST", "/api/netease/search") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let q = body_json.get("query").and_then(|v| v.as_str()).unwrap_or("");
            match tauri::async_runtime::block_on(handle_netease_search(q)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/netease/recommendations") => {
            match tauri::async_runtime::block_on(handle_netease_recommendations()) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/netease/playlist/detail") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let pid = body_json
                .get("playlistId")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            match tauri::async_runtime::block_on(handle_netease_playlist_detail(pid)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/netease/resolve") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            match tauri::async_runtime::block_on(handle_netease_resolve(&body_json)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(
                    stream,
                    404,
                    &json!({ "ok": false, "isVip": true, "error": e }),
                    origin_opt,
                ),
            }
        }
        ("GET", "/api/library/snapshot") => {
            match crate::db::with_shared_db(|db| {
                db.load_runtime_snapshot().map_err(|e| e.to_string())
            }) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/library/playlist") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let pid = body_json.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let name = body_json.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let desc = body_json
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let tids: Vec<String> = body_json
                .get("trackIds")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            if pid.is_empty() || name.is_empty() {
                send_json(
                    stream,
                    400,
                    &json!({ "ok": false, "error": "missing id or name" }),
                    origin_opt,
                );
                return;
            }
            match crate::db::with_shared_db(|db| {
                let now_ms = (crate::huawei::now_epoch_secs() * 1000) as i64;
                db.upsert_local_playlist(pid, name, desc, &tids, now_ms)
                    .map_err(|e| e.to_string())
            }) {
                Ok(()) => send_json(stream, 200, &json!({ "ok": true }), origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/library/playlist/rename") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let pid = body_json.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let name = body_json.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let desc = body_json
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if pid.is_empty() || name.trim().is_empty() {
                send_json(
                    stream,
                    400,
                    &json!({ "ok": false, "error": "missing id or name" }),
                    origin_opt,
                );
                return;
            }
            match crate::db::with_shared_db(|db| {
                let now_ms = (crate::huawei::now_epoch_secs() * 1000) as i64;
                db.rename_local_playlist(pid, name.trim(), desc, now_ms)
                    .map_err(|e| e.to_string())
            }) {
                Ok(()) => send_json(stream, 200, &json!({ "ok": true }), origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/library/playlist/delete") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let pid = body_json.get("id").and_then(|v| v.as_str()).unwrap_or("");
            if pid.is_empty() {
                send_json(
                    stream,
                    400,
                    &json!({ "ok": false, "error": "missing id" }),
                    origin_opt,
                );
                return;
            }
            match crate::db::with_shared_db(|db| {
                db.delete_local_playlist(pid).map_err(|e| e.to_string())
            }) {
                Ok(()) => send_json(stream, 200, &json!({ "ok": true }), origin_opt),
                Err(e) => send_json(stream, 500, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("GET" | "HEAD", "/api/huawei/stream") => {
            let target = query_map.get("url").cloned().unwrap_or_default();
            let range = headers.get("range").cloned();
            proxy_huawei_stream(stream, &target, range, method == "HEAD", origin_opt);
        }
        ("POST", "/api/local/scan") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            let raw_folder = body_json
                .get("folderPath")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let dir = expand_local_scan_dir(raw_folder);
            register_local_allowed_root(&dir);

            let known_cache = crate::db::with_shared_db(|db| {
                db.load_local_incremental_cache()
                    .map_err(|e| e.to_string())
            })
            .unwrap_or_default();

            match crate::local_scanner::scan_local_directory_incremental(&dir, &known_cache, |_| {})
            {
                Ok(summary) => {
                    let _ = crate::db::with_shared_db(|db| {
                        let now_ms = (crate::huawei::now_epoch_secs() * 1000) as i64;
                        db.persist_local_tracks_incremental(
                            &summary.imported_tracks,
                            &summary.stat_digests,
                            &summary.tracks_with_sidecar_lrc,
                            now_ms,
                        )
                        .map_err(|e| e.to_string())
                    });
                    let mut hydrated_sidecars = 0usize;
                    let mut tracks = Vec::with_capacity(summary.imported_tracks.len());
                    for t in summary.imported_tracks {
                        let enc = url_encode_param(&t.source_track_id);
                        let has_lrc = summary.tracks_with_sidecar_lrc.contains(&t.source_track_id);
                        let sidecar_lyrics = if has_lrc && hydrated_sidecars < 128 {
                            let parsed = crate::local_scanner::load_sidecar_or_embedded_lyrics(
                                std::path::Path::new(&t.source_track_id),
                            );
                            if !parsed.is_empty() {
                                hydrated_sidecars += 1;
                                Some(crate::bridge::to_frontend_lyrics(parsed))
                            } else {
                                None
                            }
                        } else {
                            None
                        };
                        tracks.push(json!({
                            "id": format!("local_{}", t.source_track_id),
                            "sourceTrackId": t.source_track_id,
                            "title": t.title,
                            "artists": t.artists.iter().map(|a| a.name.clone()).collect::<Vec<_>>(),
                            "album": t.album.map(|a| a.title).unwrap_or_else(|| "本地音乐目录".into()),
                            "durationSeconds": t.duration_ms.unwrap_or(240_000) / 1000,
                            "coverUrl": t.cover_url,
                            "hasSidecarLrc": has_lrc,
                            "lyrics": sidecar_lyrics,
                            "quality": t.quality,
                            "formatLabel": if t.quality == "hires" { "本地 Hi-Res" } else if t.quality == "lossless" { "本地无损" } else { "本地音频" },
                            "streamUrl": format!("http://127.0.0.1:{}/api/local/stream?path={}", active_bridge_port(), enc),
                        }));
                    }
                    send_json(
                        stream,
                        200,
                        &json!({
                            "ok": true,
                            "scannedDir": dir.to_string_lossy(),
                            "sidecarLyricsFound": summary.sidecar_lyrics_found,
                            "cachedHits": summary.cached_hits,
                            "tracks": tracks,
                        }),
                        origin_opt,
                    );
                }
                Err(e) => send_json(
                    stream,
                    400,
                    &json!({ "ok": false, "error": e, "scannedDir": dir.to_string_lossy() }),
                    origin_opt,
                ),
            }
        }
        ("POST", "/api/local/resolve") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            match handle_local_resolve(&body_json) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 404, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("GET", "/api/local/lyrics") => {
            let target = query_map.get("path").cloned().unwrap_or_default();
            match handle_local_resolve(&json!({ "path": target })) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 404, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("GET" | "HEAD", "/api/local/stream") => {
            let target = query_map.get("path").cloned().unwrap_or_default();
            let range = headers.get("range").cloned();
            serve_local_file_stream(stream, &target, range, method == "HEAD", origin_opt);
        }
        ("GET", "/api/webdav/status") => {
            if let Some(sess) = load_webdav_session() {
                send_json(
                    stream,
                    200,
                    &json!({
                        "loggedIn": true,
                        "endpoint": sess.endpoint,
                        "username": sess.username,
                        "trackCount": sess.track_count,
                    }),
                    origin_opt,
                );
            } else {
                send_json(stream, 200, &json!({ "loggedIn": false }), origin_opt);
            }
        }
        ("POST", "/api/webdav/sync") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            match tauri::async_runtime::block_on(handle_webdav_sync(&body_json)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 400, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/webdav/resolve") => {
            let body_json: Value = serde_json::from_str(&body_part).unwrap_or_else(|_| json!({}));
            match tauri::async_runtime::block_on(handle_webdav_resolve(&body_json)) {
                Ok(val) => send_json(stream, 200, &val, origin_opt),
                Err(e) => send_json(stream, 404, &json!({ "ok": false, "error": e }), origin_opt),
            }
        }
        ("POST", "/api/webdav/logout") => {
            clear_webdav_session();
            send_json(stream, 200, &json!({ "ok": true }), origin_opt);
        }
        ("GET" | "HEAD", "/api/webdav/stream") => {
            let target = query_map.get("url").cloned().unwrap_or_default();
            let range = headers.get("range").cloned();
            proxy_webdav_stream(stream, &target, range, method == "HEAD", origin_opt);
        }
        _ => {
            send_json(stream, 404, &json!({ "error": "not found" }), origin_opt);
        }
    }
}

pub fn spawn_embedded_bridge_server() {
    let mut bound_listener = None;
    for port in BRIDGE_PORT..=19450 {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", port)) {
            set_active_bridge_port(port);
            bound_listener = Some(l);
            break;
        }
    }
    if bound_listener.is_none() {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", 0)) {
            if let Ok(addr) = l.local_addr() {
                set_active_bridge_port(addr.port());
            }
            bound_listener = Some(l);
        }
    }
    let Some(listener) = bound_listener else {
        return;
    };
    std::thread::spawn(move || {
        for conn in listener.incoming().flatten() {
            let prev = ACTIVE_CONNS.fetch_add(1, Ordering::Relaxed);
            if prev >= MAX_CONCURRENT_CONNS {
                ACTIVE_CONNS.fetch_sub(1, Ordering::Relaxed);
                send_json(
                    conn,
                    503,
                    &json!({ "ok": false, "error": "bridge busy" }),
                    None,
                );
                continue;
            }
            std::thread::spawn(move || {
                handle_client(conn);
            });
        }
    });
}
