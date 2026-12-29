use crate::bridge::vault::{load_webdav_session, save_webdav_session, WebdavSession};
use crate::bridge::{
    active_bridge_port, estimate_lyrics_bytes, http_client, lyric_cache,
    read_response_text_bounded, to_frontend_lyrics, url_encode_param, MAX_LYRIC_DOWNLOAD_BYTES,
};
use crate::lyrics::{parse_hmrc, parse_lrc, parse_netease_yrc, parse_ttml};
use quick_xml::events::Event;
use quick_xml::Reader;
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use url::Url;

const MAX_PROPFIND_XML_BYTES: usize = 4 * 1024 * 1024; // 4 MiB bounded XML response
const MAX_WEBDAV_TRACKS: usize = 1500;
const MAX_WEBDAV_DIRS: usize = 80;
const MAX_WEBDAV_DEPTH: usize = 4;

const PROPFIND_MINIMAL_XML: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:resourcetype/>
    <D:getcontentlength/>
    <D:getcontenttype/>
    <D:displayname/>
  </D:prop>
</D:propfind>"#;

#[derive(Debug, Clone)]
pub struct WebdavPropItem {
    pub full_url: String,
    pub decoded_path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
}

pub fn percent_decode_utf8(input: &str) -> String {
    let mut bytes = Vec::with_capacity(input.len());
    let raw = input.as_bytes();
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' && i + 2 < raw.len() {
            if let Ok(hex_str) = std::str::from_utf8(&raw[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    bytes.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        bytes.push(raw[i]);
        i += 1;
    }
    String::from_utf8_lossy(&bytes).to_string()
}

pub fn is_allowed_webdav_url(raw_url: &str, configured_endpoint: &str) -> bool {
    let Ok(target) = Url::parse(raw_url) else {
        return false;
    };
    let Ok(base) = Url::parse(configured_endpoint) else {
        return false;
    };
    if target.scheme() != base.scheme() {
        return false;
    }
    if target.host_str().map(|s| s.to_ascii_lowercase())
        != base.host_str().map(|s| s.to_ascii_lowercase())
    {
        return false;
    }
    if target.port_or_known_default() != base.port_or_known_default() {
        return false;
    }
    let base_path = percent_decode_utf8(base.path());
    let base_prefix = base_path.trim_end_matches('/');
    let target_path = percent_decode_utf8(target.path());
    if base_prefix.is_empty() {
        true
    } else {
        target_path == base_prefix || target_path.starts_with(&format!("{base_prefix}/"))
    }
}

/// Parses RFC 4918 / Multi-Status WebDAV `PROPFIND` XML responses across AList, Synology DSM,
/// fnOS (飞牛 NAS), Jianguoyun (坚果云), Nextcloud, Caddy, and Apache `mod_dav`.
/// Automatically normalizes reverse-proxy scheme/host/port mismatches on `<D:href>` when the path
/// stays inside `parsed_base`.
pub fn parse_webdav_propfind_xml(xml: &str, parsed_base: &Url) -> Vec<WebdavPropItem> {
    let mut out = Vec::new();
    let base_path_norm = percent_decode_utf8(parsed_base.path())
        .trim_end_matches('/')
        .to_string();

    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut in_response = false;
    let mut in_resourcetype = false;
    let mut current_tag = String::new();
    let mut cur_href = String::new();
    let mut cur_is_dir = false;
    let mut cur_size: u64 = 0;

    loop {
        match reader.read_event() {
            Ok(Event::Empty(e)) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_ascii_lowercase();
                if in_response && (local == "collection" || (in_resourcetype && local.contains("collection"))) {
                    cur_is_dir = true;
                }
            }
            Ok(Event::Start(e)) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_ascii_lowercase();
                if local == "response" {
                    in_response = true;
                    in_resourcetype = false;
                    cur_href.clear();
                    cur_is_dir = false;
                    cur_size = 0;
                } else if in_response {
                    if local == "resourcetype" {
                        in_resourcetype = true;
                    } else if local == "collection" {
                        cur_is_dir = true;
                    }
                    current_tag = local;
                }
            }
            Ok(Event::Text(t)) => {
                if !in_response || current_tag.is_empty() {
                    continue;
                }
                if let Ok(val) = t.unescape() {
                    let s = val.trim();
                    if current_tag == "href" {
                        cur_href.push_str(s);
                    } else if current_tag == "getcontentlength" {
                        if let Ok(sz) = s.parse::<u64>() {
                            cur_size = sz;
                        }
                    } else if current_tag == "getcontenttype"
                        && s.to_ascii_lowercase().contains("unix-directory")
                    {
                        cur_is_dir = true;
                    }
                }
            }
            Ok(Event::End(e)) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_ascii_lowercase();
                if local == "resourcetype" {
                    in_resourcetype = false;
                } else if local == "response" && in_response {
                    in_response = false;
                    let href_trimmed = cur_href.trim();
                    if !href_trimmed.is_empty() {
                        let resolved_url = if href_trimmed.starts_with("http://")
                            || href_trimmed.starts_with("https://")
                        {
                            Url::parse(href_trimmed).ok().and_then(|mut u| {
                                let u_path = percent_decode_utf8(u.path());
                                // Re-align scheme/host/port when NAS sits behind HTTPS reverse proxy
                                let within_base = base_path_norm.is_empty()
                                    || u_path == base_path_norm
                                    || u_path.starts_with(&format!("{base_path_norm}/"));
                                if within_base {
                                    let _ = u.set_scheme(parsed_base.scheme());
                                    let _ = u.set_host(parsed_base.host_str());
                                    let _ = u.set_port(parsed_base.port());
                                    Some(u)
                                } else {
                                    None
                                }
                            })
                        } else {
                            parsed_base.join(href_trimmed).ok()
                        };

                        if let Some(mut u) = resolved_url {
                            let is_dir = cur_is_dir || href_trimmed.ends_with('/');
                            if is_dir && !u.path().ends_with('/') {
                                let with_slash = format!("{}/", u.path());
                                u.set_path(&with_slash);
                            }
                            let decoded_path = percent_decode_utf8(u.path());
                            let item_path_norm = decoded_path.trim_end_matches('/');
                            let within_base = base_path_norm.is_empty()
                                || item_path_norm.starts_with(&format!("{base_path_norm}/"));
                            if item_path_norm != base_path_norm && within_base {
                                out.push(WebdavPropItem {
                                    full_url: u.to_string(),
                                    decoded_path,
                                    is_dir,
                                    size_bytes: cur_size,
                                });
                            }
                        }
                    }
                } else if current_tag == local {
                    current_tag.clear();
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
}

async fn propfind_directory(
    dir_url: &str,
    username: &str,
    password: &str,
) -> Result<Vec<WebdavPropItem>, String> {
    let parsed_base = Url::parse(dir_url).map_err(|e| format!("WebDAV URL 格式无效: {e}"))?;
    let method = reqwest::Method::from_bytes(b"PROPFIND").unwrap();

    let send_req = |with_xml_body: bool| {
        let mut req = http_client()
            .request(method.clone(), dir_url)
            .header("Depth", "1")
            .header("User-Agent", "FutureMusicPlayer-WebDAV/1.1");
        if with_xml_body {
            req = req
                .header("Content-Type", "application/xml; charset=utf-8")
                .body(PROPFIND_MINIMAL_XML);
        }
        if !username.trim().is_empty() {
            req = req.basic_auth(username.trim(), Some(password));
        }
        req
    };

    let mut resp = send_req(true)
        .send()
        .await
        .map_err(|e| format!("连接 WebDAV 服务器失败: {e}"))?;
    let mut status = resp.status().as_u16();

    // Compatibility fallback for servers rejecting explicit PROPFIND body
    if status == 400 || status == 415 {
        resp = send_req(false)
            .send()
            .await
            .map_err(|e| format!("连接 WebDAV 服务器失败: {e}"))?;
        status = resp.status().as_u16();
    }

    if status == 401 || status == 403 {
        return Err("WebDAV 认证失败 (401/403)，请检查用户名与密码或应用授权码".into());
    }
    if status >= 400 {
        return Err(format!("WebDAV PROPFIND 返回 HTTP {status}"));
    }

    let xml = read_response_text_bounded(resp, MAX_PROPFIND_XML_BYTES)
        .await
        .map_err(|e| format!("读取 WebDAV 响应失败: {e}"))?;
    Ok(parse_webdav_propfind_xml(&xml, &parsed_base))
}

pub async fn handle_webdav_sync(body: &Value) -> Result<Value, String> {
    let saved = load_webdav_session();
    let endpoint_raw = body
        .get("endpoint")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| saved.as_ref().map(|s| s.endpoint.clone()))
        .ok_or_else(|| {
            "请填写 WebDAV 服务器地址 (如 http://192.168.1.x:5244/dav/Music)".to_string()
        })?;

    let username = body
        .get("username")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .or_else(|| saved.as_ref().map(|s| s.username.clone()))
        .unwrap_or_default();

    let password = body
        .get("password")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| saved.as_ref().map(|s| s.password.clone()))
        .unwrap_or_default();

    let mut endpoint = endpoint_raw;
    if !endpoint.starts_with("http://") && !endpoint.starts_with("https://") {
        endpoint = format!("http://{endpoint}");
    }
    if !endpoint.ends_with('/') {
        endpoint.push('/');
    }

    let audio_exts = [
        "flac", "mp3", "wav", "m4a", "ogg", "aac", "ape", "dsf", "opus", "aiff", "aif", "wv",
    ];
    let lyric_exts = ["lrc", "hmrc", "ttml", "yrc"];

    let mut visited_dirs: HashSet<String> = HashSet::new();
    let mut queue: VecDeque<(String, usize)> = VecDeque::new();
    visited_dirs.insert(endpoint.clone());
    queue.push_back((endpoint.clone(), 0));

    let mut audio_files: Vec<WebdavPropItem> = Vec::new();
    let mut sidecar_stems: HashSet<String> = HashSet::new();
    let mut root_err: Option<String> = None;
    let sem = Arc::new(Semaphore::new(5));

    while !queue.is_empty()
        && audio_files.len() < MAX_WEBDAV_TRACKS
        && visited_dirs.len() < MAX_WEBDAV_DIRS
    {
        let mut batch = Vec::with_capacity(5);
        while let Some(next) = queue.pop_front() {
            batch.push(next);
            if batch.len() >= 5 {
                break;
            }
        }
        let mut join_set = JoinSet::new();
        for (dir_url, depth) in batch {
            let u = username.clone();
            let p = password.clone();
            let sem_c = sem.clone();
            join_set.spawn(async move {
                let _permit = sem_c.acquire().await;
                let res = propfind_directory(&dir_url, &u, &p).await;
                (depth, res)
            });
        }
        while let Some(res) = join_set.join_next().await {
            let Ok((depth, prop_res)) = res else {
                continue;
            };
            match prop_res {
                Ok(items) => {
                    for item in items {
                        if item.is_dir {
                            if depth < MAX_WEBDAV_DEPTH
                                && visited_dirs.len() < MAX_WEBDAV_DIRS
                                && visited_dirs.insert(item.full_url.clone())
                            {
                                queue.push_back((item.full_url, depth + 1));
                            }
                        } else if let Some(ext) = Path::new(&item.decoded_path)
                            .extension()
                            .and_then(|e| e.to_str())
                            .map(|s| s.to_ascii_lowercase())
                        {
                            if audio_exts.contains(&ext.as_str())
                                && audio_files.len() < MAX_WEBDAV_TRACKS
                            {
                                audio_files.push(item);
                            } else if lyric_exts.contains(&ext.as_str()) {
                                if let Some(stem_key) = strip_extension_key(&item.decoded_path) {
                                    sidecar_stems.insert(stem_key);
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    if depth == 0 && root_err.is_none() {
                        root_err = Some(e);
                    }
                }
            }
        }
    }

    if audio_files.is_empty() {
        if let Some(e) = root_err {
            return Err(e);
        }
    }

    let mut db_inputs = Vec::with_capacity(audio_files.len());
    let mut frontend_tracks = Vec::with_capacity(audio_files.len());

    for file in audio_files {
        let p = Path::new(&file.decoded_path);
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();

        let stem = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("未知曲目")
            .trim();
        let parent_album = p
            .parent()
            .and_then(|par| par.file_name())
            .and_then(|n| n.to_str())
            .filter(|n| !n.is_empty() && *n != "dav" && *n != "Music" && *n != "music")
            .unwrap_or("WebDAV 云盘专辑")
            .to_string();

        let (artist_name, title_str) = if let Some((left, right)) = stem.split_once(" - ") {
            (left.trim().to_string(), right.trim().to_string())
        } else {
            ("WebDAV 典藏".to_string(), stem.to_string())
        };

        let is_lossless = matches!(
            ext.as_str(),
            "flac" | "wav" | "ape" | "dsf" | "aiff" | "aif" | "wv"
        );
        let quality = if ext == "dsf" || file.size_bytes > 45_000_000 {
            "hires"
        } else if is_lossless {
            "lossless"
        } else {
            "standard"
        };
        let format_label = match ext.as_str() {
            "flac" => "WebDAV FLAC",
            "wav" => "WebDAV WAV",
            "ape" => "WebDAV APE",
            "dsf" => "WebDAV DSD",
            "aiff" | "aif" => "WebDAV AIFF",
            "wv" => "WebDAV WavPack",
            "m4a" | "aac" => "WebDAV AAC/ALAC",
            "opus" | "ogg" => "WebDAV OGG/Opus",
            _ => "WebDAV MP3",
        };

        let est_duration_sec = if file.size_bytes > 0 {
            let bytes_per_sec = if is_lossless { 115_000 } else { 40_000 };
            (file.size_bytes / bytes_per_sec).clamp(60, 900) as i64
        } else {
            235
        };

        let has_sidecar_lrc = strip_extension_key(&file.decoded_path)
            .map(|k| sidecar_stems.contains(&k))
            .unwrap_or(false);

        let stream_url = format!(
            "http://127.0.0.1:{}/api/webdav/stream?url={}",
            active_bridge_port(),
            url_encode_param(&file.full_url)
        );
        let canon_id = crate::db::LibraryDb::canonical_id_for("webdav", &file.full_url);
        let frontend_id = format!("webdav_{canon_id}");

        db_inputs.push(crate::db::SourceTrackInput {
            source: "webdav".into(),
            source_track_id: file.full_url.clone(),
            title: title_str.clone(),
            artists: vec![crate::db::ArtistDto {
                id: String::new(),
                name: artist_name.clone(),
            }],
            album: Some(crate::db::AlbumDto {
                id: String::new(),
                title: parent_album.clone(),
            }),
            duration_ms: Some(est_duration_sec * 1000),
            cover_url: String::new(),
            access: "full".into(),
            quality: quality.into(),
        });

        frontend_tracks.push(json!({
            "id": frontend_id,
            "source": "webdav",
            "sourceTrackId": file.full_url,
            "title": title_str,
            "artists": [artist_name],
            "album": parent_album,
            "durationSeconds": est_duration_sec,
            "coverUrl": "",
            "isFavorite": false,
            "hasSidecarLrc": has_sidecar_lrc,
            "quality": quality,
            "formatLabel": format_label,
            "streamUrl": stream_url,
        }));
    }

    let sess = WebdavSession {
        endpoint: endpoint.clone(),
        username: username.clone(),
        password: password.clone(),
        track_count: frontend_tracks.len(),
    };
    save_webdav_session(&sess);

    let ep_c = endpoint.clone();
    let db_in_c = db_inputs;
    let _ = tokio::task::spawn_blocking(move || {
        crate::db::with_shared_db(|db| {
            let now_ms = (crate::huawei::now_epoch_secs() * 1000) as i64;
            db.persist_webdav_tracks(&ep_c, &db_in_c, now_ms)
                .map_err(|e| e.to_string())
        })
    })
    .await;

    let track_ids: Vec<String> = frontend_tracks
        .iter()
        .filter_map(|t| t.get("id").and_then(|v| v.as_str()).map(String::from))
        .collect();

    let playlist = json!({
        "id": "pl_webdav_root",
        "kind": "imported",
        "source": "webdav",
        "sourcePlaylistId": endpoint,
        "name": "WebDAV · 云盘无损曲库",
        "description": format!("来自 {} 的 WebDAV 远程无损曲库", endpoint),
        "coverUrl": "",
        "trackCount": frontend_tracks.len(),
        "trackIds": track_ids,
    });

    Ok(json!({
        "ok": true,
        "endpoint": endpoint,
        "username": username,
        "tracks": frontend_tracks,
        "playlists": [playlist],
    }))
}

fn strip_extension_key(decoded_path: &str) -> Option<String> {
    let last_slash = decoded_path.rfind('/').unwrap_or(0);
    let last_dot = decoded_path.rfind('.')?;
    if last_dot <= last_slash {
        return None;
    }
    Some(decoded_path[..last_dot].to_lowercase())
}

fn build_webdav_sidecar_url(raw_url: &str, ext: &str) -> Option<String> {
    let mut u = Url::parse(raw_url).ok()?;
    let path = u.path().to_string();
    let last_slash = path.rfind('/').unwrap_or(0);
    let last_dot = path.rfind('.')?;
    if last_dot <= last_slash {
        return None;
    }
    let sidecar_path = format!("{}.{ext}", &path[..last_dot]);
    u.set_path(&sidecar_path);
    Some(u.to_string())
}

pub async fn handle_webdav_resolve(body: &Value) -> Result<Value, String> {
    let raw_url = body
        .get("contentCode")
        .or_else(|| body.get("url"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if raw_url.is_empty() {
        return Err("缺少 WebDAV 曲目 URL".into());
    }
    let Some(sess) = load_webdav_session() else {
        return Err("尚未连接 WebDAV 挂载源".into());
    };
    if !is_allowed_webdav_url(raw_url, &sess.endpoint) {
        return Err("WebDAV 曲目 URL 与已挂载服务器不匹配".into());
    }

    let stream_url = format!(
        "http://127.0.0.1:{}/api/webdav/stream?url={}",
        active_bridge_port(),
        url_encode_param(raw_url)
    );

    let lyric_key = format!("dav:{raw_url}");
    let parsed_lyrics = if let Some(cached) = lyric_cache().get(&lyric_key) {
        cached
    } else {
        let mut found = Vec::new();
        for ext in ["hmrc", "lrc"] {
            let Some(candidate_url) = build_webdav_sidecar_url(raw_url, ext) else {
                continue;
            };
            let mut req = http_client()
                .get(&candidate_url)
                .timeout(Duration::from_millis(1200))
                .header("User-Agent", "FutureMusicPlayer-WebDAV/1.1");
            if !sess.username.trim().is_empty() {
                req = req.basic_auth(sess.username.trim(), Some(&sess.password));
            }
            if let Ok(resp) = req.send().await {
                if resp.status().is_success() {
                    if let Ok(raw_text) =
                        read_response_text_bounded(resp, MAX_LYRIC_DOWNLOAD_BYTES).await
                    {
                        let lines = match ext {
                            "hmrc" => parse_hmrc(&raw_text),
                            "ttml" => parse_ttml(&raw_text).unwrap_or_default(),
                            "yrc" => parse_netease_yrc(&raw_text),
                            _ => parse_lrc(&raw_text),
                        };
                        if !lines.is_empty() {
                            let weight = estimate_lyrics_bytes(&lines);
                            lyric_cache().insert(lyric_key.clone(), lines.clone(), weight);
                            found = lines;
                            break;
                        }
                    }
                }
            }
        }
        found
    };

    let lower_url = raw_url.to_ascii_lowercase();
    let is_lossless = lower_url.contains(".flac")
        || lower_url.contains(".wav")
        || lower_url.contains(".ape")
        || lower_url.contains(".dsf")
        || lower_url.contains(".aiff")
        || lower_url.contains(".wv");

    Ok(json!({
        "ok": true,
        "contentCode": raw_url,
        "streamUrl": stream_url,
        "quality": if is_lossless { "lossless" } else { "standard" },
        "formatLabel": if is_lossless { "WebDAV 无损直出" } else { "WebDAV 原盘流" },
        "isPreview": false,
        "resolvedSource": "webdav",
        "lyrics": to_frontend_lyrics(parsed_lyrics),
    }))
}
