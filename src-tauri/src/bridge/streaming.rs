use crate::bridge::vault::{is_allowed_local_audio_path, load_webdav_session};
use crate::bridge::webdav_api::is_allowed_webdav_url;
use crate::bridge::{
    active_bridge_port, estimate_lyrics_bytes, lyric_cache, stream_http_client, to_frontend_lyrics,
    url_encode_param,
};
use crate::huawei::is_safe_resource_url;
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::TcpStream;
use url::Url;

const LOCAL_STREAM_CHUNK_BYTES: usize = 64 * 1024; // 64 KiB fixed stack chunk

pub(crate) fn is_allowed_origin(origin: &str) -> bool {
    let o = origin.trim().trim_end_matches('/');
    matches!(
        o,
        "tauri://localhost"
            | "https://tauri.localhost"
            | "http://tauri.localhost"
            | "http://localhost:1420"
            | "http://127.0.0.1:1420"
    )
}

pub(crate) fn cors_headers_for_origin(origin: Option<&str>) -> String {
    match origin {
        Some(o) if is_allowed_origin(o) => {
            format!("Access-Control-Allow-Origin: {o}\r\nVary: Origin\r\n")
        }
        _ => String::new(),
    }
}

pub(crate) fn status_text_for(status: u16) -> &'static str {
    match status {
        200 => "200 OK",
        206 => "206 Partial Content",
        400 => "400 Bad Request",
        401 => "401 Unauthorized",
        403 => "403 Forbidden",
        404 => "404 Not Found",
        413 => "413 Payload Too Large",
        416 => "416 Range Not Satisfiable",
        502 => "502 Bad Gateway",
        503 => "503 Service Unavailable",
        _ => "500 Internal Server Error",
    }
}

pub(crate) fn send_json(mut stream: TcpStream, status: u16, payload: &Value, origin: Option<&str>) {
    let body = serde_json::to_vec(payload).unwrap_or_default();
    let cors = cors_headers_for_origin(origin);
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\n{}Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Range\r\nConnection: close\r\n\r\n",
        status_text_for(status),
        body.len(),
        cors
    );
    let mut packet = Vec::with_capacity(header.len() + body.len());
    packet.extend_from_slice(header.as_bytes());
    packet.extend_from_slice(&body);
    let _ = stream.write_all(&packet);
}

pub(crate) fn is_safe_stream_proxy_url(raw: &str) -> bool {
    if is_safe_resource_url(raw) {
        return true;
    }
    let Ok(u) = Url::parse(raw) else {
        return false;
    };
    if (u.scheme() != "https" && u.scheme() != "http")
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return false;
    }
    if let Some(port) = u.port() {
        if port != 80 && port != 443 {
            return false;
        }
    }
    let Some(host) = u.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    host == "music.163.com" || host.ends_with(".music.126.net") || host.ends_with(".126.net")
}

pub(crate) async fn send_upstream_with_safe_redirects<F>(
    initial_url: &str,
    range_header: Option<&str>,
    is_head: bool,
    basic_auth: Option<(&str, &str)>,
    user_agent: &str,
    validator: F,
) -> Result<reqwest::Response, String>
where
    F: Fn(&str) -> bool,
{
    let client = stream_http_client();
    let mut current_url = initial_url.to_string();
    for _ in 0..4 {
        if !validator(&current_url) {
            return Err("redirect target rejected".into());
        }
        let mut req = if is_head {
            client.head(&current_url)
        } else {
            client.get(&current_url)
        };
        req = req.header("User-Agent", user_agent);
        if let Some((u, p)) = basic_auth {
            if !u.trim().is_empty() {
                req = req.basic_auth(u.trim(), Some(p));
            }
        }
        if let Some(r) = range_header {
            req = req.header("Range", r);
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        let status = resp.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc) = resp.headers().get("location").and_then(|v| v.to_str().ok()) {
                if let Ok(base) = Url::parse(&current_url) {
                    if let Ok(next) = base.join(loc) {
                        current_url = next.to_string();
                        continue;
                    }
                }
            }
            return Err("invalid redirect location".into());
        }
        return Ok(resp);
    }
    Err("too many redirects".into())
}

pub fn parse_http_byte_range(range_hdr: &str, total: u64) -> Result<(u64, u64), ()> {
    if total == 0 {
        return Err(());
    }
    let spec = range_hdr.trim().strip_prefix("bytes=").ok_or(())?.trim();
    if spec.is_empty() || spec.contains(',') {
        return Err(());
    }
    let (start_s, end_s) = spec.split_once('-').ok_or(())?;
    let start_s = start_s.trim();
    let end_s = end_s.trim();

    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        let start = total.saturating_sub(suffix);
        return Ok((start, total - 1));
    }

    let start: u64 = start_s.parse().map_err(|_| ())?;
    if start >= total {
        return Err(());
    }
    let end = if end_s.is_empty() {
        total - 1
    } else {
        let parsed_end: u64 = end_s.parse().map_err(|_| ())?;
        parsed_end.min(total - 1)
    };
    if start > end {
        return Err(());
    }
    Ok((start, end))
}

/// Streams Huawei / NetEase audio chunks directly from upstream to client socket
/// with HTTP Range forwarding and zero full-file RAM buffering.
pub(crate) fn proxy_huawei_stream(
    mut stream: TcpStream,
    raw_url: &str,
    range_header: Option<String>,
    is_head: bool,
    origin: Option<&str>,
) {
    if !is_safe_stream_proxy_url(raw_url) {
        send_json(stream, 400, &json!({ "error": "invalid stream url" }), origin);
        return;
    }
    let url_owned = raw_url.to_string();
    let cors = cors_headers_for_origin(origin);
    let origin_owned = origin.map(|s| s.to_string());
    tauri::async_runtime::block_on(async move {
        let mut upstream = match send_upstream_with_safe_redirects(
            &url_owned,
            range_header.as_deref(),
            is_head,
            None,
            "FutureMusic/0.1.0",
            is_safe_stream_proxy_url,
        )
        .await
        {
            Ok(u) => u,
            Err(err) => {
                send_json(
                    stream,
                    502,
                    &json!({ "error": format!("upstream stream error: {err}") }),
                    origin_owned.as_deref(),
                );
                return;
            }
        };

        let status = upstream.status().as_u16();
        let ct_raw = upstream
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream");
        let ct = if (status == 200 || status == 206)
            && (ct_raw.contains("x-flac") || url_owned.to_ascii_lowercase().contains(".flac"))
        {
            "audio/flac".to_string()
        } else {
            ct_raw.to_string()
        };
        let cl = upstream
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let cr = upstream
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());

        let mut hdr = format!(
            "HTTP/1.1 {}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\n{}Connection: close\r\n",
            status_text_for(status),
            ct,
            cors
        );
        if let Some(len_str) = cl {
            hdr.push_str(&format!("Content-Length: {}\r\n", len_str));
        }
        if let Some(c_range) = cr {
            hdr.push_str(&format!("Content-Range: {}\r\n", c_range));
        }
        hdr.push_str("\r\n");

        if stream.write_all(hdr.as_bytes()).is_err() || is_head {
            return;
        }
        while let Ok(Some(chunk)) = upstream.chunk().await {
            if stream.write_all(&chunk).is_err() {
                break;
            }
        }
    });
}

/// Streams WebDAV FLAC/WAV/DSD/MP3 audio in bounded network chunks with RFC 7233 HTTP Range
/// passthrough (supporting instant scrubbing without buffering full lossless files in RAM).
pub(crate) fn proxy_webdav_stream(
    mut stream: TcpStream,
    raw_url: &str,
    range_header: Option<String>,
    is_head: bool,
    origin: Option<&str>,
) {
    let Some(sess) = load_webdav_session() else {
        send_json(stream, 401, &json!({ "error": "webdav not connected" }), origin);
        return;
    };
    if !is_allowed_webdav_url(raw_url, &sess.endpoint) {
        send_json(
            stream,
            403,
            &json!({ "error": "webdav url origin mismatch" }),
            origin,
        );
        return;
    }
    let url_owned = raw_url.to_string();
    let endpoint_owned = sess.endpoint.clone();
    let cors = cors_headers_for_origin(origin);
    let origin_owned = origin.map(|s| s.to_string());
    tauri::async_runtime::block_on(async move {
        let mut upstream = match send_upstream_with_safe_redirects(
            &url_owned,
            range_header.as_deref(),
            is_head,
            Some((sess.username.as_str(), sess.password.as_str())),
            "FutureMusicPlayer-WebDAV/1.0",
            |candidate| is_allowed_webdav_url(candidate, &endpoint_owned),
        )
        .await
        {
            Ok(u) => u,
            Err(err) => {
                send_json(
                    stream,
                    502,
                    &json!({ "error": format!("webdav upstream error: {err}") }),
                    origin_owned.as_deref(),
                );
                return;
            }
        };

        let status = upstream.status().as_u16();
        let lower_url = url_owned.to_ascii_lowercase();
        let ct_raw = upstream
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream");
        let ct = if status == 200 || status == 206 {
            if lower_url.contains(".flac") || ct_raw.contains("flac") {
                "audio/flac".to_string()
            } else if lower_url.contains(".mp3") {
                "audio/mpeg".to_string()
            } else if lower_url.contains(".wav") {
                "audio/wav".to_string()
            } else if lower_url.contains(".m4a") || lower_url.contains(".aac") {
                "audio/mp4".to_string()
            } else if lower_url.contains(".ogg") || lower_url.contains(".opus") {
                "audio/ogg".to_string()
            } else {
                ct_raw.to_string()
            }
        } else {
            ct_raw.to_string()
        };
        let cl = upstream
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let cr = upstream
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());

        let mut hdr = format!(
            "HTTP/1.1 {}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\n{}Connection: close\r\n",
            status_text_for(status),
            ct,
            cors
        );
        if let Some(len_str) = cl {
            hdr.push_str(&format!("Content-Length: {}\r\n", len_str));
        }
        if let Some(c_range) = cr {
            hdr.push_str(&format!("Content-Range: {}\r\n", c_range));
        }
        hdr.push_str("\r\n");

        if stream.write_all(hdr.as_bytes()).is_err() || is_head {
            return;
        }
        while let Ok(Some(chunk)) = upstream.chunk().await {
            if stream.write_all(&chunk).is_err() {
                break;
            }
        }
    });
}

/// Streams local disk audio in fixed 64 KiB stack chunks with RFC 7233 Byte-Range (206 / 416) support.
pub(crate) fn serve_local_file_stream(
    mut stream: TcpStream,
    file_path: &str,
    range_header: Option<String>,
    is_head: bool,
    origin: Option<&str>,
) {
    let Some(canon) = is_allowed_local_audio_path(file_path) else {
        send_json(
            stream,
            403,
            &json!({ "error": "forbidden local audio path" }),
            origin,
        );
        return;
    };
    let Ok(mut file) = fs::File::open(&canon) else {
        send_json(stream, 404, &json!({ "error": "file not found" }), origin);
        return;
    };
    let Ok(meta) = file.metadata() else {
        send_json(stream, 404, &json!({ "error": "stat failed" }), origin);
        return;
    };
    let total = meta.len();
    let ext = canon
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" | "aac" => "audio/mp4",
        "ogg" | "opus" => "audio/ogg",
        "aiff" | "aif" => "audio/aiff",
        _ => "audio/flac",
    };
    let cors = cors_headers_for_origin(origin);

    if let Some(ref raw_range) = range_header {
        match parse_http_byte_range(raw_range, total) {
            Ok((start, end)) => {
                let chunk_len = end - start + 1;
                if file.seek(SeekFrom::Start(start)).is_err() {
                    send_json(stream, 500, &json!({ "error": "seek failed" }), origin);
                    return;
                }
                let hdr = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nAccept-Ranges: bytes\r\n{}Connection: close\r\n\r\n",
                    mime, chunk_len, start, end, total, cors
                );
                if stream.write_all(hdr.as_bytes()).is_err() || is_head {
                    return;
                }
                let mut remaining = chunk_len;
                let mut buf = [0u8; LOCAL_STREAM_CHUNK_BYTES];
                while remaining > 0 {
                    let to_read = (remaining as usize).min(buf.len());
                    let Ok(n) = file.read(&mut buf[..to_read]) else {
                        break;
                    };
                    if n == 0 || stream.write_all(&buf[..n]).is_err() {
                        break;
                    }
                    remaining -= n as u64;
                }
                return;
            }
            Err(()) => {
                let hdr = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\n{}Connection: close\r\n\r\n",
                    total, cors
                );
                let _ = stream.write_all(hdr.as_bytes());
                return;
            }
        }
    }

    let hdr = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\n{}Connection: close\r\n\r\n",
        mime, total, cors
    );
    if stream.write_all(hdr.as_bytes()).is_err() || is_head {
        return;
    }
    let mut buf = [0u8; LOCAL_STREAM_CHUNK_BYTES];
    while let Ok(n) = file.read(&mut buf) {
        if n == 0 || stream.write_all(&buf[..n]).is_err() {
            break;
        }
    }
}

/// Resolves a local audio file's stream URL and loads any sidecar `.lrc`/`.hmrc`/`.ttml`/`.yrc`
/// or embedded tag lyrics on demand (cached in `BRIDGE_LYRIC_CACHE`).
pub fn handle_local_resolve(body: &Value) -> Result<Value, String> {
    let raw_path = body
        .get("contentCode")
        .or_else(|| body.get("path"))
        .or_else(|| body.get("sourceTrackId"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let stripped = raw_path.strip_prefix("local_").unwrap_or(raw_path);
    let Some(canon) = is_allowed_local_audio_path(stripped) else {
        return Err("本地音频文件路径未授权或文件不存在".into());
    };
    let canon_str = canon.to_string_lossy().to_string();
    let cache_key = format!("loc:{canon_str}");
    let lines = if let Some(cached) = lyric_cache().get(&cache_key) {
        cached
    } else {
        let loaded = crate::local_scanner::load_sidecar_or_embedded_lyrics(&canon);
        if !loaded.is_empty() {
            let weight = estimate_lyrics_bytes(&loaded);
            lyric_cache().insert(cache_key, loaded.clone(), weight);
        }
        loaded
    };

    let ext = canon
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("flac")
        .to_ascii_lowercase();
    let is_lossless = matches!(ext.as_str(), "flac" | "wav" | "aiff" | "aif" | "ape" | "wv");
    let stream_url = format!(
        "http://127.0.0.1:{}/api/local/stream?path={}",
        active_bridge_port(),
        url_encode_param(&canon_str)
    );

    Ok(json!({
        "ok": true,
        "contentCode": canon_str,
        "streamUrl": stream_url,
        "quality": if is_lossless { "lossless" } else { "standard" },
        "formatLabel": format!("本地 {}", ext.to_ascii_uppercase()),
        "isPreview": false,
        "hasSidecarLrc": !lines.is_empty(),
        "lyrics": to_frontend_lyrics(lines),
    }))
}
