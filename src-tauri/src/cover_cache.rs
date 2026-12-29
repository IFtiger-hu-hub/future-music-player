use crate::cache::{ByteBoundedLruCache, CacheStats};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

pub const MAX_COVER_CACHE_ENTRIES: usize = 64;
pub const MAX_COVER_CACHE_BYTES: usize = 24 * 1024 * 1024; // 24 MiB strict byte cap
pub const MAX_COVER_DOWNLOAD_BYTES: usize = 5 * 1024 * 1024; // 5 MiB max per image

static COVER_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static COVER_LRU_CACHE: OnceLock<ByteBoundedLruCache<String>> = OnceLock::new();

fn cover_http_client() -> &'static reqwest::Client {
    COVER_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .pool_max_idle_per_host(4)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn cover_cache() -> &'static ByteBoundedLruCache<String> {
    COVER_LRU_CACHE.get_or_init(|| {
        ByteBoundedLruCache::new(
            MAX_COVER_CACHE_ENTRIES,
            MAX_COVER_CACHE_BYTES,
            Some(Duration::from_secs(30 * 60)),
        )
    })
}

pub fn cover_cache_stats() -> CacheStats {
    cover_cache().stats()
}

pub fn is_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0xc0) == 64) // CGNAT 100.64.0.0/10
        }
        IpAddr::V6(v6) => {
            if let Some(mapped_v4) = v6.to_ipv4_mapped() {
                if is_disallowed_ip(IpAddr::V4(mapped_v4)) {
                    return true;
                }
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00 // ULA fc00::/7
                || (v6.segments()[0] & 0xffc0) == 0xfe80 // Link-local fe80::/10
        }
    }
}

pub async fn validate_public_cover_url(raw: &str) -> Result<Url, String> {
    let u = Url::parse(raw).map_err(|_| "invalid cover url".to_string())?;
    if (u.scheme() != "https" && u.scheme() != "http")
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err("unsupported cover url scheme".into());
    }
    let host = u
        .host_str()
        .ok_or_else(|| "cover url missing host".to_string())?
        .to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return Err("blocked local cover host".into());
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        if is_disallowed_ip(ip) {
            return Err("blocked private or loopback cover ip".into());
        }
    } else {
        let port = u.port_or_known_default().unwrap_or(443);
        let addrs = tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|e| format!("cover dns lookup failed: {e}"))?;
        let mut saw_addr = false;
        for addr in addrs {
            saw_addr = true;
            if is_disallowed_ip(addr.ip()) {
                return Err("blocked private or loopback cover ip".into());
            }
        }
        if !saw_addr {
            return Err("cover host resolved to no addresses".into());
        }
    }
    Ok(u)
}

pub async fn fetch_and_cache_cover_data_url(url: String) -> Result<String, String> {
    if url.starts_with("data:image/") {
        if url.len() > MAX_COVER_DOWNLOAD_BYTES * 2 {
            return Err("inline cover data url exceeds size limit".into());
        }
        return Ok(url);
    }

    let cache = cover_cache();
    if let Some(cached) = cache.get(&url) {
        return Ok(cached);
    }

    let client = cover_http_client();
    let mut current = validate_public_cover_url(&url).await?.to_string();
    let mut resp_opt = None;
    for _ in 0..4 {
        let resp = client
            .get(&current)
            .header(
                "User-Agent",
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            )
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if matches!(resp.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            if let Some(loc) = resp.headers().get("location").and_then(|v| v.to_str().ok()) {
                let base = Url::parse(&current).map_err(|e| e.to_string())?;
                let next = base.join(loc).map_err(|e| e.to_string())?;
                current = validate_public_cover_url(next.as_str()).await?.to_string();
                continue;
            }
            return Err("invalid cover redirect".into());
        }
        resp_opt = Some(resp);
        break;
    }

    let mut resp = resp_opt.ok_or_else(|| "too many cover redirects".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    if let Some(cl) = resp.content_length() {
        if cl > MAX_COVER_DOWNLOAD_BYTES as u64 {
            return Err("cover image exceeds 5 MiB limit".into());
        }
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .split(';')
        .next()
        .unwrap_or("image/jpeg")
        .trim()
        .to_ascii_lowercase();
    if !content_type.starts_with("image/") {
        return Err(format!("unexpected cover content-type: {content_type}"));
    }

    let initial_cap = resp
        .content_length()
        .map(|n| (n as usize).min(256 * 1024))
        .unwrap_or(32 * 1024);
    let mut bytes = Vec::with_capacity(initial_cap);
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len().saturating_add(chunk.len()) > MAX_COVER_DOWNLOAD_BYTES {
            return Err("cover image exceeds 5 MiB limit".into());
        }
        bytes.extend_from_slice(&chunk);
    }

    let b64 = STANDARD.encode(&bytes);
    let data_url = format!("data:{content_type};base64,{b64}");
    let byte_len = data_url.len();
    cache.insert(url, data_url.clone(), byte_len);
    Ok(data_url)
}
