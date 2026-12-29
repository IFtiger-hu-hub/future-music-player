pub mod huawei_api;
pub mod netease_api;
pub mod router;
pub mod streaming;
pub mod vault;
pub mod webdav_api;

pub use huawei_api::{
    handle_huawei_favorite, handle_playlist_detail, handle_recommendations, handle_resolve,
    handle_search, handle_sync,
};
pub use netease_api::{
    handle_netease_playlist_detail, handle_netease_qr_create, handle_netease_qr_poll,
    handle_netease_recommendations, handle_netease_resolve, handle_netease_search,
    handle_netease_sync, normalize_netease_track,
};
pub use router::spawn_embedded_bridge_server;
pub use streaming::handle_local_resolve;
pub use vault::{
    clear_netease_session, clear_persisted_session, clear_webdav_session, expand_local_scan_dir,
    is_huawei_session_expired, load_netease_session, load_persisted_session, load_webdav_session,
    register_local_allowed_root, save_netease_session, save_persisted_session, save_webdav_session,
    NeteaseSession, WebdavSession,
};
pub use webdav_api::{
    handle_webdav_resolve, handle_webdav_sync, is_allowed_webdav_url, parse_webdav_propfind_xml,
    WebdavPropItem,
};

use crate::cache::ByteBoundedLruCache;
use crate::lyrics::LyricLine;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

pub const BRIDGE_PORT: u16 = 19420;
pub const MAX_LYRIC_DOWNLOAD_BYTES: usize = 512 * 1024; // 512 KiB max lyric payload

const MAX_META_CACHE_ENTRIES: usize = 96;
const MAX_META_CACHE_BYTES: usize = 6 * 1024 * 1024; // 6 MiB cap
const MAX_LYRIC_CACHE_ENTRIES: usize = 128;
const MAX_LYRIC_CACHE_BYTES: usize = 6 * 1024 * 1024; // 6 MiB cap
const MAX_STREAM_CACHE_ENTRIES: usize = 96;
const MAX_STREAM_CACHE_BYTES: usize = 2 * 1024 * 1024; // 2 MiB cap

static ACTIVE_BRIDGE_PORT: AtomicU16 = AtomicU16::new(BRIDGE_PORT);
static SHARED_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static STREAM_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

static BRIDGE_METADATA_CACHE: OnceLock<ByteBoundedLruCache<Value>> = OnceLock::new();
static BRIDGE_LYRIC_CACHE: OnceLock<ByteBoundedLruCache<Vec<LyricLine>>> = OnceLock::new();
static BRIDGE_STREAM_CACHE: OnceLock<ByteBoundedLruCache<Value>> = OnceLock::new();

pub fn active_bridge_port() -> u16 {
    ACTIVE_BRIDGE_PORT.load(Ordering::Relaxed)
}

pub(crate) fn set_active_bridge_port(port: u16) {
    ACTIVE_BRIDGE_PORT.store(port, Ordering::Relaxed);
}

pub(crate) fn http_client() -> &'static reqwest::Client {
    SHARED_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(25))
            .pool_max_idle_per_host(6)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

pub(crate) fn stream_http_client() -> &'static reqwest::Client {
    STREAM_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .read_timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .pool_max_idle_per_host(6)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

pub(crate) fn metadata_cache() -> &'static ByteBoundedLruCache<Value> {
    BRIDGE_METADATA_CACHE.get_or_init(|| {
        ByteBoundedLruCache::new(
            MAX_META_CACHE_ENTRIES,
            MAX_META_CACHE_BYTES,
            Some(Duration::from_secs(90)),
        )
    })
}

pub(crate) fn lyric_cache() -> &'static ByteBoundedLruCache<Vec<LyricLine>> {
    BRIDGE_LYRIC_CACHE.get_or_init(|| {
        ByteBoundedLruCache::new(
            MAX_LYRIC_CACHE_ENTRIES,
            MAX_LYRIC_CACHE_BYTES,
            Some(Duration::from_secs(20 * 60)),
        )
    })
}

pub(crate) fn stream_resolve_cache() -> &'static ByteBoundedLruCache<Value> {
    BRIDGE_STREAM_CACHE.get_or_init(|| {
        ByteBoundedLruCache::new(
            MAX_STREAM_CACHE_ENTRIES,
            MAX_STREAM_CACHE_BYTES,
            Some(Duration::from_secs(150)),
        )
    })
}

pub(crate) fn estimate_json_bytes(val: &Value) -> usize {
    serde_json::to_vec(val)
        .map(|b| b.len())
        .unwrap_or(512)
        .max(64)
}

pub(crate) fn estimate_lyrics_bytes(lines: &[LyricLine]) -> usize {
    let mut total = std::mem::size_of_val(lines);
    for l in lines {
        total = total
            .saturating_add(l.text.len())
            .saturating_add(l.translation.as_ref().map(|s| s.len()).unwrap_or(0))
            .saturating_add(l.romanization.as_ref().map(|s| s.len()).unwrap_or(0))
            .saturating_add(l.words.len() * 32);
    }
    total.max(64)
}

/// Reads an HTTP response text body with a strict `max_bytes` ceiling so malformed or oversized
/// upstream payloads never trigger unbounded `Vec` allocation in RAM.
pub(crate) async fn read_response_text_bounded(
    mut resp: reqwest::Response,
    max_bytes: usize,
) -> Result<String, String> {
    if let Some(cl) = resp.content_length() {
        if cl > max_bytes as u64 {
            return Err(format!("response exceeds {} bytes limit", max_bytes));
        }
    }
    let init_cap = resp
        .content_length()
        .map(|n| (n as usize).min(64 * 1024))
        .unwrap_or(8 * 1024);
    let mut buf = Vec::with_capacity(init_cap);
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(format!("response stream exceeds {} bytes limit", max_bytes));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

pub(crate) fn url_encode_param(raw: &str) -> String {
    url::form_urlencoded::byte_serialize(raw.as_bytes()).collect()
}

pub(crate) fn format_listen_count(raw_times: u64) -> String {
    if raw_times >= 10_000 {
        format!("{:.1}万", (raw_times as f64) / 10_000.0)
    } else if raw_times > 0 {
        format!("{}", raw_times)
    } else {
        "热门".into()
    }
}

pub(crate) fn to_frontend_lyrics(lines: Vec<LyricLine>) -> Vec<Value> {
    lines
        .into_iter()
        .map(|l| {
            let words: Vec<Value> = l
                .words
                .into_iter()
                .map(|w| {
                    json!({
                        "text": w.text,
                        "startMs": w.start_ms,
                        "endMs": w.end_ms,
                    })
                })
                .collect();
            json!({
                "timeMs": l.time_ms,
                "endMs": l.end_ms,
                "text": l.text,
                "romanization": l.romanization,
                "translation": l.translation,
                "words": if words.is_empty() { Value::Null } else { Value::Array(words) },
            })
        })
        .collect()
}
