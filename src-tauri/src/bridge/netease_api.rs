use crate::bridge::huawei_api::handle_resolve;
use crate::bridge::streaming::is_safe_stream_proxy_url;
use crate::bridge::vault::{
    is_allowed_local_audio_path, load_netease_session, load_persisted_session, load_webdav_session,
    save_netease_session, NeteaseSession,
};
use crate::bridge::webdav_api::is_allowed_webdav_url;
use crate::bridge::{
    active_bridge_port, estimate_json_bytes, estimate_lyrics_bytes, format_listen_count,
    http_client, lyric_cache, metadata_cache, read_response_text_bounded, stream_resolve_cache,
    to_frontend_lyrics, url_encode_param, MAX_LYRIC_DOWNLOAD_BYTES,
};
use crate::lyrics::{
    merge_lyric_romanizations, merge_lyric_subtitles, parse_lrc, parse_netease_yrc, LyricLine,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

fn sanitize_netease_cover(raw: &str) -> String {
    let trimmed = raw.trim().replace("http://", "https://");
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.contains("126.net") && !trimmed.contains("param=") {
        if trimmed.contains('?') {
            format!("{trimmed}&param=300y300")
        } else {
            format!("{trimmed}?param=300y300")
        }
    } else {
        trimmed
    }
}

/// Normalizes a public NetEase track entry with transparent `isVip`, `isTrial`, `fee`, and `access`
/// metadata so Guest Mode plays free tracks seamlessly and delegates VIP-restricted tracks to the
/// user's authorized Huawei Music VIP, WebDAV, or Local lossless library.
pub fn normalize_netease_track(item: &Value) -> Option<Value> {
    let id_str = item
        .get("id")
        .and_then(|v| {
            v.as_i64()
                .map(|n| n.to_string())
                .or_else(|| v.as_str().map(|s| s.to_string()))
        })?
        .trim()
        .to_string();
    let title = item
        .get("name")
        .and_then(|v| v.as_str())?
        .trim()
        .to_string();
    if id_str.is_empty() || title.is_empty() {
        return None;
    }

    let mut artists: Vec<String> = Vec::new();
    if let Some(arr) = item
        .get("ar")
        .or_else(|| item.get("artists"))
        .and_then(|v| v.as_array())
    {
        for a in arr {
            if let Some(n) = a.get("name").and_then(|v| v.as_str()) {
                let trimmed = n.trim();
                if !trimmed.is_empty() {
                    artists.push(trimmed.to_string());
                }
            }
        }
    }
    if artists.is_empty() {
        artists.push("未知歌手".to_string());
    }

    let album_obj = item.get("al").or_else(|| item.get("album"));
    let album = album_obj
        .and_then(|a| a.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("网易云音乐")
        .trim()
        .to_string();
    let raw_cover = album_obj
        .and_then(|a| a.get("picUrl"))
        .or_else(|| item.get("picUrl"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let cover_url = sanitize_netease_cover(raw_cover);

    let dur_ms = item
        .get("dt")
        .or_else(|| item.get("duration"))
        .and_then(|v| v.as_u64())
        .unwrap_or(225_000);
    let duration_seconds = (dur_ms / 1000).max(1);

    let fee = item
        .get("fee")
        .or_else(|| item.get("privilege").and_then(|p| p.get("fee")))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let has_trial_flag = item
        .get("freeTrialInfo")
        .map(|f| !f.is_null())
        .unwrap_or(false)
        || item
            .get("privilege")
            .and_then(|p| p.get("freeTrialPrivilege"))
            .and_then(|ftp| ftp.get("resConsumable"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
    let is_vip = fee == 1 || fee == 4;
    let is_trial = is_vip || has_trial_flag;

    Some(json!({
        "id": format!("ncm_{id_str}"),
        "sourceTrackId": id_str,
        "title": title,
        "artists": artists,
        "album": album,
        "durationSeconds": duration_seconds,
        "coverUrl": cover_url,
        "fee": fee,
        "isVip": is_vip,
        "isTrial": is_trial,
        "access": if is_vip { "preview" } else { "full" },
        "source": "netease",
    }))
}

async fn netease_get(url: &str, cookie: Option<&str>) -> Result<Value, String> {
    let client = http_client();
    let mut req = client
        .get(url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        )
        .header("Referer", "https://music.163.com/");
    if let Some(c) = cookie.filter(|s| !s.trim().is_empty()) {
        req = req.header("Cookie", c);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("网易云请求失败: {e}"))?;
    resp.json::<Value>()
        .await
        .map_err(|e| format!("网易云响应解析失败: {e}"))
}

async fn netease_post_form(
    url: &str,
    form: &[(&str, String)],
    cookie: Option<&str>,
) -> Result<Value, String> {
    let client = http_client();
    let mut req = client
        .post(url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        )
        .header("Referer", "https://music.163.com/")
        .form(form);
    if let Some(c) = cookie.filter(|s| !s.trim().is_empty()) {
        req = req.header("Cookie", c);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("网易云 POST 请求失败: {e}"))?;
    resp.json::<Value>()
        .await
        .map_err(|e| format!("网易云响应解析失败: {e}"))
}

pub async fn handle_netease_search(query: &str) -> Result<Value, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(json!({ "ok": true, "tracks": [] }));
    }
    let cache_key = format!("ncm:search:{q}");
    if let Some(cached) = metadata_cache().get(&cache_key) {
        return Ok(cached);
    }

    let enc = url_encode_param(q);
    let url = format!(
        "https://music.163.com/api/cloudsearch/pc?s={enc}&type=1&offset=0&limit=30"
    );
    let sess = load_netease_session();
    let cookie = sess.as_ref().map(|s| s.cookie.as_str());
    let data = netease_get(&url, cookie).await?;
    let mut tracks = Vec::new();
    if let Some(songs) = data
        .get("result")
        .and_then(|r| r.get("songs"))
        .and_then(|v| v.as_array())
    {
        for s in songs {
            if let Some(norm) = normalize_netease_track(s) {
                tracks.push(norm);
            }
        }
    }
    let out = json!({ "ok": true, "tracks": tracks });
    metadata_cache().insert(cache_key, out.clone(), estimate_json_bytes(&out));
    Ok(out)
}

pub async fn handle_netease_recommendations() -> Result<Value, String> {
    let cache_key = "ncm:rec:default".to_string();
    if let Some(cached) = metadata_cache().get(&cache_key) {
        return Ok(cached);
    }

    let sess = load_netease_session();
    let cookie = sess.as_ref().map(|s| s.cookie.as_str());
    let data = netease_get(
        "https://music.163.com/api/personalized/playlist?limit=10",
        cookie,
    )
    .await?;
    let mut playlists = Vec::new();
    if let Some(items) = data.get("result").and_then(|v| v.as_array()) {
        for p in items {
            let pid = p
                .get("id")
                .and_then(|v| {
                    v.as_i64()
                        .map(|n| n.to_string())
                        .or_else(|| v.as_str().map(|s| s.to_string()))
                })
                .unwrap_or_default();
            let title = p
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if pid.is_empty() || title.is_empty() {
                continue;
            }
            let cover = sanitize_netease_cover(
                p.get("picUrl")
                    .or_else(|| p.get("coverImgUrl"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            );
            let track_count = p.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(30);
            let play_count_raw = p
                .get("playCount")
                .and_then(|v| v.as_f64().map(|f| f as u64).or_else(|| v.as_u64()))
                .unwrap_or(500_000);
            let desc = p
                .get("copywriter")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("网易云音乐官方推荐歌单")
                .to_string();

            playlists.push(json!({
                "id": format!("pl_ncm_{pid}"),
                "sourcePlaylistId": pid,
                "source": "netease",
                "title": title,
                "description": desc,
                "coverUrl": cover,
                "trackCount": track_count,
                "playCount": format_listen_count(play_count_raw),
            }));
        }
    }
    let out = json!({ "ok": true, "playlists": playlists });
    if !playlists.is_empty() {
        metadata_cache().insert(cache_key, out.clone(), estimate_json_bytes(&out));
    }
    Ok(out)
}

pub async fn handle_netease_playlist_detail(playlist_id: &str) -> Result<Value, String> {
    let raw_id = playlist_id
        .trim()
        .strip_prefix("pl_ncm_")
        .or_else(|| playlist_id.trim().strip_prefix("pl_"))
        .unwrap_or(playlist_id.trim());
    if raw_id.is_empty() {
        return Err("missing netease playlist id".into());
    }

    let cache_key = format!("ncm:pl:{raw_id}");
    if let Some(cached) = metadata_cache().get(&cache_key) {
        return Ok(cached);
    }

    let sess = load_netease_session();
    let cookie = sess.as_ref().map(|s| s.cookie.as_str());
    let detail = netease_post_form(
        "https://music.163.com/api/v6/playlist/detail",
        &[
            ("id", raw_id.to_string()),
            ("n", "100".to_string()),
            ("s", "0".to_string()),
        ],
        cookie,
    )
    .await?;

    let pl = detail
        .get("playlist")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let mut tracks = Vec::new();
    let mut seen = HashSet::new();

    if let Some(list) = pl.get("tracks").and_then(|v| v.as_array()) {
        for item in list {
            if let Some(norm) = normalize_netease_track(item) {
                let cid = norm["sourceTrackId"].as_str().unwrap_or("").to_string();
                if seen.insert(cid) {
                    tracks.push(norm);
                }
            }
        }
    }

    if let Some(track_ids_arr) = pl.get("trackIds").and_then(|v| v.as_array()) {
        let missing_ids: Vec<String> = track_ids_arr
            .iter()
            .take(150)
            .filter_map(|t| {
                t.get("id").and_then(|v| {
                    v.as_i64()
                        .map(|n| n.to_string())
                        .or_else(|| v.as_str().map(|s| s.to_string()))
                })
            })
            .filter(|id| !seen.contains(id))
            .collect();

        if !missing_ids.is_empty() {
            let c_objs: Vec<Value> = missing_ids
                .iter()
                .map(|id| json!({ "id": id.parse::<i64>().unwrap_or(0) }))
                .collect();
            let c_str = serde_json::to_string(&c_objs).unwrap_or_else(|_| "[]".into());
            if let Ok(s_detail) = netease_post_form(
                "https://music.163.com/api/v3/song/detail",
                &[("c", c_str)],
                cookie,
            )
            .await
            {
                if let Some(songs) = s_detail.get("songs").and_then(|v| v.as_array()) {
                    for s in songs {
                        if let Some(norm) = normalize_netease_track(s) {
                            let cid = norm["sourceTrackId"].as_str().unwrap_or("").to_string();
                            if seen.insert(cid) {
                                tracks.push(norm);
                            }
                        }
                    }
                }
            }
        }
    }

    let name = pl
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("网易云歌单")
        .trim()
        .to_string();
    let description = pl
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("来自网易云音乐歌单")
        .replace('\n', " ")
        .trim()
        .to_string();
    let cover = sanitize_netease_cover(
        pl.get("coverImgUrl")
            .or_else(|| pl.get("picUrl"))
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    );

    let out = json!({
        "ok": true,
        "playlistId": format!("pl_ncm_{raw_id}"),
        "sourcePlaylistId": raw_id,
        "source": "netease",
        "name": name,
        "description": description,
        "coverUrl": cover,
        "tracks": tracks,
    });
    if !tracks.is_empty() {
        metadata_cache().insert(cache_key, out.clone(), estimate_json_bytes(&out));
    }
    Ok(out)
}

fn extract_digits_id(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.is_empty() && trimmed.chars().all(|c| c.is_ascii_digit()) {
        return trimmed.to_string();
    }
    if let Some(pos) = trimmed.find("id=") {
        let after = &trimmed[pos + 3..];
        let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            return digits;
        }
    }
    String::new()
}

/// Detects whether the user entered a direct public NetEase playlist URL or `playlist:<id>` / `pl_ncm_<id>`
/// in Guest Mode so public playlists can be imported directly without needing a user UID or login.
fn extract_direct_playlist_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed
        .strip_prefix("playlist:")
        .or_else(|| trimmed.strip_prefix("pl_ncm_"))
    {
        let digits = extract_digits_id(rest);
        if !digits.is_empty() {
            return Some(digits);
        }
    }
    if trimmed.contains("playlist") {
        let digits = extract_digits_id(trimmed);
        if !digits.is_empty() {
            return Some(digits);
        }
    }
    None
}

async fn resolve_netease_uid_from_input(raw_input: &str) -> Result<String, String> {
    let trimmed = raw_input.trim();
    if trimmed.is_empty() {
        return Err("请输入您的网易云音乐昵称、数字 UID、主页链接或公开歌单链接".into());
    }
    let direct_digits = extract_digits_id(trimmed);
    if !direct_digits.is_empty() {
        return Ok(direct_digits);
    }

    let enc = url_encode_param(trimmed);
    let url = format!(
        "https://music.163.com/api/cloudsearch/pc?s={enc}&type=1002&offset=0&limit=5"
    );
    let data = netease_get(&url, None).await?;
    if let Some(users) = data
        .get("result")
        .and_then(|r| r.get("userprofiles"))
        .and_then(|v| v.as_array())
    {
        if let Some(exact_or_first) = users
            .iter()
            .find(|u| {
                u.get("nickname")
                    .and_then(|n| n.as_str())
                    .map(|n| n.trim().eq_ignore_ascii_case(trimmed))
                    .unwrap_or(false)
            })
            .or_else(|| users.first())
        {
            if let Some(uid) = exact_or_first.get("userId").and_then(|v| {
                v.as_i64()
                    .map(|n| n.to_string())
                    .or_else(|| v.as_str().map(|s| s.to_string()))
            }) {
                if !uid.is_empty() {
                    return Ok(uid);
                }
            }
        }
    }
    Err(format!(
        "未找到昵称为「{trimmed}」的网易云用户，请检查昵称、UID 或直接粘贴公开歌单链接"
    ))
}

pub async fn handle_netease_qr_create() -> Result<Value, String> {
    let data = netease_get(
        "https://music.163.com/api/login/qrcode/unikey?type=1",
        None,
    )
    .await?;
    let unikey = data
        .get("unikey")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if unikey.is_empty() {
        return Err("无法从网易云获取扫码 unikey".into());
    }
    let qr_url = format!(
        "https://music.163.com/login?codekey={}",
        url_encode_param(&unikey)
    );
    let code =
        qrcode::QrCode::new(qr_url.as_bytes()).map_err(|e| format!("二维码生成失败: {e}"))?;
    let svg = code
        .render()
        .min_dimensions(200, 200)
        .dark_color(qrcode::render::svg::Color("#18181A"))
        .light_color(qrcode::render::svg::Color("#FFFFFF"))
        .build();

    Ok(json!({
        "ok": true,
        "unikey": unikey,
        "qrUrl": qr_url,
        "qrSvg": svg,
    }))
}

pub async fn handle_netease_qr_poll(body: &Value) -> Result<Value, String> {
    let key = body
        .get("unikey")
        .or_else(|| body.get("key"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if key.is_empty() {
        return Err("missing unikey".into());
    }
    let fallback_nick = body
        .get("nickname")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let url = format!(
        "https://music.163.com/api/login/qrcode/client/login?type=1&key={}",
        url_encode_param(key)
    );
    let client = http_client();
    let resp = client
        .get(&url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        )
        .header("Referer", "https://music.163.com/")
        .send()
        .await
        .map_err(|e| format!("扫码状态查询失败: {e}"))?;

    let mut cookie_map: BTreeMap<String, String> = BTreeMap::new();
    for val in resp.headers().get_all("set-cookie") {
        if let Ok(s) = val.to_str() {
            if let Some(pair) = s.split(';').next() {
                if let Some((k, v)) = pair.trim().split_once('=') {
                    let cname = k.trim();
                    let cval = v.trim();
                    if cval.is_empty() || s.to_ascii_lowercase().contains("max-age=0") {
                        cookie_map.remove(cname);
                    } else {
                        cookie_map.insert(cname.to_string(), cval.to_string());
                    }
                }
            }
        }
    }
    let cookie_header = cookie_map
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ");

    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("扫码状态解析失败: {e}"))?;

    let code = data.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
    let message = data
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let scanned_nick = data
        .get("nickname")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let scanned_avatar = data
        .get("avatarUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if code == 803 {
        let mut uid = String::new();
        let mut nickname = if !scanned_nick.is_empty() {
            scanned_nick.clone()
        } else {
            fallback_nick
        };
        let mut avatar_url = sanitize_netease_cover(&scanned_avatar);

        if !cookie_header.is_empty() {
            if let Ok(acc) = netease_get(
                "https://music.163.com/api/nuser/account/get",
                Some(&cookie_header),
            )
            .await
            {
                if let Some(prof) = acc.get("profile") {
                    if let Some(u) = prof.get("userId").and_then(|v| {
                        v.as_i64()
                            .map(|n| n.to_string())
                            .or_else(|| v.as_str().map(|s| s.to_string()))
                    }) {
                        uid = u;
                    }
                    if let Some(n) = prof.get("nickname").and_then(|v| v.as_str()) {
                        nickname = n.trim().to_string();
                    }
                    if let Some(av) = prof.get("avatarUrl").and_then(|v| v.as_str()) {
                        avatar_url = sanitize_netease_cover(av);
                    }
                }
            }
        }

        if uid.is_empty() {
            return Err("扫码登录未能获取账号 UID，请重试".into());
        }

        save_netease_session(&NeteaseSession {
            uid: uid.clone(),
            nickname: nickname.clone(),
            avatar_url: avatar_url.clone(),
            cookie: cookie_header.clone(),
        });

        return Ok(json!({
            "ok": true,
            "code": 803,
            "message": "扫码登录成功",
            "uid": uid,
            "nickname": nickname,
            "avatarUrl": avatar_url,
            "hasCookie": !cookie_header.is_empty(),
        }));
    }

    Ok(json!({
        "ok": true,
        "code": code,
        "message": message,
        "nickname": scanned_nick,
        "avatarUrl": sanitize_netease_cover(&scanned_avatar),
    }))
}

pub async fn handle_netease_sync(body: &Value) -> Result<Value, String> {
    let existing = load_netease_session();
    let input_str = body
        .get("playlistId")
        .or_else(|| body.get("uid"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| existing.as_ref().map(|s| s.uid.clone()))
        .unwrap_or_default();

    let cookie = body
        .get("cookie")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| existing.as_ref().map(|s| s.cookie.clone()))
        .unwrap_or_default();

    // Direct public playlist import in Zero-Login Guest Mode!
    if body.get("playlistId").and_then(|v| v.as_str()).is_some()
        || extract_direct_playlist_id(&input_str).is_some()
    {
        let pid = body
            .get("playlistId")
            .and_then(|v| v.as_str())
            .map(extract_digits_id)
            .filter(|s| !s.is_empty())
            .or_else(|| extract_direct_playlist_id(&input_str))
            .ok_or_else(|| "无效的网易云公开歌单 ID".to_string())?;

        let det = handle_netease_playlist_detail(&pid).await?;
        let pl_tracks = det
            .get("tracks")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if pl_tracks.is_empty() {
            return Err("未能获取到该公开歌单曲目，请确认歌单是否为公开状态".into());
        }
        let pl_track_ids: Vec<String> = pl_tracks
            .iter()
            .filter_map(|t| t.get("id").and_then(|v| v.as_str()).map(String::from))
            .collect();
        let pname = det
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("网易云公开歌单")
            .to_string();
        let pdesc = det
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("网易云访客模式公开歌单")
            .to_string();
        let pcover = det
            .get("coverUrl")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let guest_uid = existing
            .as_ref()
            .map(|s| s.uid.clone())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| format!("guest_pl_{pid}"));
        let guest_nick = existing
            .as_ref()
            .map(|s| s.nickname.clone())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| format!("访客歌单 · {pname}"));

        let playlists = vec![json!({
            "id": format!("pl_ncm_{pid}"),
            "sourcePlaylistId": pid,
            "source": "netease",
            "name": pname,
            "description": pdesc,
            "coverUrl": pcover,
            "trackCount": pl_track_ids.len(),
            "trackIds": pl_track_ids,
            "tracks": pl_tracks,
        })];

        let uid_c = guest_uid.clone();
        let nick_c = guest_nick.clone();
        let pl_c = playlists.clone();
        let _ = tokio::task::spawn_blocking(move || {
            crate::db::with_shared_db(|db| {
                let now_ms = (crate::huawei::now_epoch_secs() * 1000) as i64;
                db.persist_netease_sync(&uid_c, &nick_c, &[], &pl_c, now_ms)
                    .map_err(|e| e.to_string())
            })
        })
        .await;

        return Ok(json!({
            "ok": true,
            "guestMode": cookie.is_empty(),
            "uid": guest_uid,
            "nickname": guest_nick,
            "avatarUrl": pcover,
            "tracks": [],
            "playlists": playlists,
        }));
    }

    let raw_uid = resolve_netease_uid_from_input(&input_str).await?;
    let url = format!(
        "https://music.163.com/api/user/playlist?uid={}&limit=30&offset=0",
        url_encode_param(&raw_uid)
    );
    let data = netease_get(&url, Some(&cookie)).await?;
    let Some(pl_arr) = data.get("playlist").and_then(|v| v.as_array()) else {
        return Err("未能获取到该 UID 的公开歌单，请检查 UID 是否正确".into());
    };
    if pl_arr.is_empty() {
        return Err("该网易云 UID 下暂无公开歌单".into());
    }

    let mut nickname = format!("UID {raw_uid}");
    let mut avatar_url = String::new();
    if let Some(creator) = pl_arr.first().and_then(|p| p.get("creator")) {
        if let Some(n) = creator.get("nickname").and_then(|v| v.as_str()) {
            if !n.trim().is_empty() {
                nickname = n.trim().to_string();
            }
        }
        if let Some(av) = creator.get("avatarUrl").and_then(|v| v.as_str()) {
            avatar_url = sanitize_netease_cover(av);
        }
    }

    let sess = NeteaseSession {
        uid: raw_uid.clone(),
        nickname: nickname.clone(),
        avatar_url: avatar_url.clone(),
        cookie: cookie.clone(),
    };
    save_netease_session(&sess);

    let sem = Arc::new(Semaphore::new(5));
    let mut join_set = JoinSet::new();
    let pl_slice: Vec<(usize, Value)> = pl_arr.iter().take(12).cloned().enumerate().collect();

    for (idx, p) in pl_slice {
        let pid = p
            .get("id")
            .and_then(|v| {
                v.as_i64()
                    .map(|n| n.to_string())
                    .or_else(|| v.as_str().map(|s| s.to_string()))
            })
            .unwrap_or_default();
        if pid.is_empty() {
            continue;
        }
        let sem_c = sem.clone();
        join_set.spawn(async move {
            let det = if idx < 5 {
                let _permit = sem_c.acquire().await;
                handle_netease_playlist_detail(&pid).await.ok()
            } else {
                None
            };
            (idx, p, pid, det)
        });
    }

    let mut results = Vec::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(item) = res {
            results.push(item);
        }
    }
    results.sort_by_key(|(idx, _, _, _)| *idx);

    let mut fav_tracks = Vec::new();
    let mut playlists = Vec::new();
    let mut seen_fav = HashSet::new();

    for (idx, p, pid, det_opt) in results {
        let pname = p
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("网易云歌单")
            .trim()
            .to_string();
        let pcover = sanitize_netease_cover(
            p.get("coverImgUrl")
                .or_else(|| p.get("picUrl"))
                .and_then(|v| v.as_str())
                .unwrap_or(""),
        );
        let pcount = p.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(0);
        let pdesc = p
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("来自网易云音乐同步歌单")
            .replace('\n', " ")
            .trim()
            .to_string();

        let mut pl_tracks = Vec::new();
        let mut pl_track_ids = Vec::new();
        if let Some(det) = det_opt {
            if let Some(arr) = det.get("tracks").and_then(|v| v.as_array()) {
                for t in arr {
                    if let Some(tid) = t.get("id").and_then(|v| v.as_str()) {
                        pl_track_ids.push(tid.to_string());
                    }
                    if idx == 0 {
                        let cid = t
                            .get("sourceTrackId")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        if seen_fav.insert(cid) {
                            fav_tracks.push(t.clone());
                        }
                    }
                    pl_tracks.push(t.clone());
                }
            }
        }

        playlists.push(json!({
            "id": format!("pl_ncm_{pid}"),
            "sourcePlaylistId": pid,
            "source": "netease",
            "name": pname,
            "description": if pdesc.is_empty() { "来自网易云音乐账号歌单".to_string() } else { pdesc },
            "coverUrl": pcover,
            "trackCount": pcount.max(pl_track_ids.len() as u64),
            "trackIds": pl_track_ids,
            "tracks": pl_tracks,
        }));
    }

    let uid_c = raw_uid.clone();
    let nick_c = nickname.clone();
    let fav_c = fav_tracks.clone();
    let pl_c = playlists.clone();
    let _ = tokio::task::spawn_blocking(move || {
        crate::db::with_shared_db(|db| {
            let now_ms = (crate::huawei::now_epoch_secs() * 1000) as i64;
            db.persist_netease_sync(&uid_c, &nick_c, &fav_c, &pl_c, now_ms)
                .map_err(|e| e.to_string())
        })
    })
    .await;

    Ok(json!({
        "ok": true,
        "guestMode": cookie.is_empty(),
        "uid": raw_uid,
        "nickname": nickname,
        "avatarUrl": avatar_url,
        "tracks": fav_tracks,
        "playlists": playlists,
    }))
}

async fn fetch_netease_lyrics(song_id: &str) -> Vec<LyricLine> {
    if song_id.is_empty() {
        return Vec::new();
    }
    let cache_key = format!("ncm:{song_id}");
    if let Some(cached) = lyric_cache().get(&cache_key) {
        return cached;
    }

    let url = format!(
        "https://music.163.com/api/song/lyric?id={}&lv=1&kv=1&tv=-1&rv=-1&yv=1",
        url_encode_param(song_id)
    );
    let client = http_client();
    let Ok(resp) = client
        .get(&url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        )
        .header("Referer", "https://music.163.com/")
        .send()
        .await
    else {
        return Vec::new();
    };
    let Ok(raw_body) = read_response_text_bounded(resp, MAX_LYRIC_DOWNLOAD_BYTES).await else {
        return Vec::new();
    };
    let Ok(data) = serde_json::from_str::<Value>(&raw_body) else {
        return Vec::new();
    };

    let yrc_raw = data
        .get("yrc")
        .and_then(|v| v.get("lyric"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let lrc_raw = data
        .get("lrc")
        .and_then(|v| v.get("lyric"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let tlyric_raw = data
        .get("tlyric")
        .and_then(|v| v.get("lyric"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let romalrc_raw = data
        .get("romalrc")
        .and_then(|v| v.get("lyric"))
        .and_then(|v| v.get("lyric").or(Some(v)))
        .and_then(|v| v.as_str())
        .unwrap_or_else(|| {
            data.get("romalrc")
                .and_then(|v| v.get("lyric"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
        });

    let mut lines = if !yrc_raw.trim().is_empty() {
        let parsed_yrc = parse_netease_yrc(yrc_raw);
        if parsed_yrc.is_empty() {
            parse_lrc(lrc_raw)
        } else {
            parsed_yrc
        }
    } else {
        parse_lrc(lrc_raw)
    };

    if !tlyric_raw.trim().is_empty() {
        let trans_lines = parse_lrc(tlyric_raw);
        lines = merge_lyric_subtitles(lines, &trans_lines);
    }
    if !romalrc_raw.trim().is_empty() {
        let roma_lines = parse_lrc(romalrc_raw);
        lines = merge_lyric_romanizations(lines, &roma_lines);
    }

    if !lines.is_empty() {
        let weight = estimate_lyrics_bytes(&lines);
        lyric_cache().insert(cache_key, lines.clone(), weight);
    }
    lines
}

/// Policy-compliant NetEase playback resolver:
/// 1) Streams free public tracks directly in Zero-Login Guest Mode (or authorized tracks if the
///    user signed in with their own official NetEase account).
/// 2) NEVER bypasses NetEase VIP paywalls/DRM or uses third-party pirated unlockers.
/// 3) When a track is VIP-restricted (`fee == 1` or `freeTrialInfo` present), automatically falls
///    back to the user's authorized **Local lossless**, **WebDAV lossless**, or **Huawei Music VIP**
///    library using `matcher.rs` version-safe matching, while preserving bilingual/romaji lyrics.
pub async fn handle_netease_resolve(body: &Value) -> Result<Value, String> {
    let raw_id_val = body
        .get("contentCode")
        .or_else(|| body.get("sourceTrackId"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let mut song_id = raw_id_val
        .strip_prefix("ncm_")
        .unwrap_or(raw_id_val)
        .to_string();
    let title = body
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let artist = body
        .get("artist")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let duration_hint = body
        .get("durationSeconds")
        .and_then(|v| v.as_f64());

    if song_id.is_empty() || !song_id.chars().all(|c| c.is_ascii_digit()) {
        let q = format!("{title} {artist}").trim().to_string();
        if !q.is_empty() {
            if let Ok(sres) = handle_netease_search(&q).await {
                if let Some(first) = sres
                    .get("tracks")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                {
                    song_id = first
                        .get("sourceTrackId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                }
            }
        }
    }

    let cache_key = format!("ncm:{song_id}:{title}:{artist}");
    if !song_id.is_empty() {
        if let Some(cached) = stream_resolve_cache().get(&cache_key) {
            return Ok(cached);
        }
    }

    let sess = load_netease_session();
    let cookie = sess.as_ref().map(|s| s.cookie.as_str());

    let lyrics_fut = async {
        if !song_id.is_empty() {
            fetch_netease_lyrics(&song_id).await
        } else {
            Vec::new()
        }
    };
    let stream_fut = async {
        if song_id.is_empty() {
            return (String::new(), false, 0i64);
        }
        let enhance_url = format!(
            "https://music.163.com/api/song/enhance/player/url?ids=%5B{}%5D&br=320000",
            url_encode_param(&song_id)
        );
        if let Ok(pdata) = netease_get(&enhance_url, cookie).await {
            if let Some(first) = pdata
                .get("data")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
            {
                let fee = first.get("fee").and_then(|v| v.as_i64()).unwrap_or(0);
                let is_trial = first
                    .get("freeTrialInfo")
                    .map(|f| !f.is_null())
                    .unwrap_or(false);
                if let Some(u) = first.get("url").and_then(|v| v.as_str()) {
                    let trimmed = u.trim();
                    if is_safe_stream_proxy_url(trimmed) {
                        return (trimmed.to_string(), is_trial, fee);
                    }
                }
                return (String::new(), is_trial, fee);
            }
        }
        (String::new(), false, 0i64)
    };

    let (ncm_lyrics, (direct_url, is_free_trial, fee)) = tokio::join!(lyrics_fut, stream_fut);
    let is_vip = fee == 1 || fee == 4 || is_free_trial || direct_url.is_empty();

    // 1. Free full track (or user's own official VIP session): stream directly!
    if !direct_url.is_empty() && !is_free_trial {
        let stream_url = format!(
            "http://127.0.0.1:{}/api/huawei/stream?url={}",
            active_bridge_port(),
            url_encode_param(&direct_url)
        );
        let is_flac = direct_url.to_ascii_lowercase().contains(".flac");
        let res = json!({
            "ok": true,
            "contentCode": song_id,
            "streamUrl": stream_url,
            "rawStreamUrl": direct_url,
            "quality": if is_flac { "lossless" } else { "standard" },
            "formatLabel": if is_flac { "网易云无损 FLAC" } else { "网易云 320k MP3" },
            "fee": fee,
            "isVip": fee == 1 || fee == 4,
            "isTrial": false,
            "isPreview": false,
            "resolvedSource": "netease",
            "resolvedBy": "netease",
            "lyrics": to_frontend_lyrics(ncm_lyrics),
        });
        if !song_id.is_empty() {
            stream_resolve_cache().insert(cache_key, res.clone(), estimate_json_bytes(&res));
        }
        return Ok(res);
    }

    // 2. Authorized cross-source fallback when NetEase track is VIP-restricted or 30s trial:
    // Priority A: User's own Local lossless or WebDAV lossless library via SQLite + matcher.rs
    if !title.is_empty() {
        let title_owned = title.to_string();
        let artist_owned = artist.to_string();
        let local_or_dav = tokio::task::spawn_blocking(move || {
            crate::db::with_shared_db(|db| {
                Ok(db.find_authorized_fallback_match(&title_owned, &artist_owned, duration_hint))
            })
            .ok()
            .flatten()
        })
        .await
        .ok()
        .flatten();

        if let Some(matched) = local_or_dav {
            if matched.source == "local" {
                if let Some(canon_path) = is_allowed_local_audio_path(&matched.source_track_id) {
                    let canon_str = canon_path.to_string_lossy().to_string();
                    let stream_url = format!(
                        "http://127.0.0.1:{}/api/local/stream?path={}",
                        active_bridge_port(),
                        url_encode_param(&canon_str)
                    );
                    let final_lyrics = if !ncm_lyrics.is_empty() {
                        ncm_lyrics.clone()
                    } else {
                        crate::local_scanner::load_sidecar_or_embedded_lyrics(&canon_path)
                    };
                    let res = json!({
                        "ok": true,
                        "contentCode": canon_str,
                        "streamUrl": stream_url,
                        "quality": matched.quality,
                        "formatLabel": "本地无损 · 音源回退",
                        "fee": fee,
                        "isVip": is_vip,
                        "isTrial": false,
                        "isPreview": false,
                        "fallbackFrom": "netease",
                        "resolvedSource": "local",
                        "resolvedBy": "local_fallback",
                        "durationSeconds": matched.duration_seconds,
                        "lyrics": to_frontend_lyrics(final_lyrics),
                    });
                    if !song_id.is_empty() {
                        stream_resolve_cache().insert(
                            cache_key,
                            res.clone(),
                            estimate_json_bytes(&res),
                        );
                    }
                    return Ok(res);
                }
            } else if matched.source == "webdav" {
                if let Some(dav_sess) = load_webdav_session() {
                    if is_allowed_webdav_url(&matched.source_track_id, &dav_sess.endpoint) {
                        let stream_url = format!(
                            "http://127.0.0.1:{}/api/webdav/stream?url={}",
                            active_bridge_port(),
                            url_encode_param(&matched.source_track_id)
                        );
                        let res = json!({
                            "ok": true,
                            "contentCode": matched.source_track_id,
                            "streamUrl": stream_url,
                            "quality": matched.quality,
                            "formatLabel": "WebDAV 无损 · 音源回退",
                            "fee": fee,
                            "isVip": is_vip,
                            "isTrial": false,
                            "isPreview": false,
                            "fallbackFrom": "netease",
                            "resolvedSource": "webdav",
                            "resolvedBy": "webdav_fallback",
                            "durationSeconds": matched.duration_seconds,
                            "lyrics": to_frontend_lyrics(ncm_lyrics),
                        });
                        if !song_id.is_empty() {
                            stream_resolve_cache().insert(
                                cache_key,
                                res.clone(),
                                estimate_json_bytes(&res),
                            );
                        }
                        return Ok(res);
                    }
                }
            }
        }

        // Priority B: User's authorized Huawei Music VIP session
        let hw_sess = load_persisted_session();
        let ncm_has_word_lyrics = ncm_lyrics.iter().any(|l| !l.words.is_empty());
        let fallback_req = json!({
            "contentCode": "",
            "title": title,
            "artist": artist,
            "quality": body.get("quality").and_then(|v| v.as_str()).unwrap_or("lossless"),
            "skipLyrics": ncm_has_word_lyrics,
        });
        if let Ok(mut hw_resolved) = handle_resolve(hw_sess.as_ref(), &fallback_req).await {
            let is_hw_preview = hw_resolved
                .get("isPreview")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            // Only prefer Huawei fallback over NetEase trial if Huawei gave a full authorized stream (or NetEase had no URL at all)
            if !is_hw_preview || direct_url.is_empty() {
                if let Some(obj) = hw_resolved.as_object_mut() {
                    obj.insert("fee".into(), json!(fee));
                    obj.insert("isVip".into(), json!(true));
                    obj.insert("isTrial".into(), json!(is_hw_preview));
                    obj.insert("fallbackFrom".into(), json!("netease"));
                    obj.insert("resolvedSource".into(), json!("huawei"));
                    obj.insert("resolvedBy".into(), json!("huawei_unblock"));
                    let hw_qual = obj
                        .get("quality")
                        .and_then(|v| v.as_str())
                        .unwrap_or("standard");
                    let label = if is_hw_preview {
                        "华为试听片段"
                    } else if hw_qual == "hires" {
                        "华为 24-bit 无损回退 · FLAC"
                    } else if hw_qual == "lossless" {
                        "华为无损点亮 · FLAC"
                    } else {
                        "华为点亮 · 320k MP3"
                    };
                    obj.insert("formatLabel".into(), json!(label));

                    let hw_has_word_lyrics = obj
                        .get("lyrics")
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter().any(|l| {
                                l.get("words")
                                    .and_then(|w| w.as_array())
                                    .map(|a| !a.is_empty())
                                    .unwrap_or(false)
                            })
                        })
                        .unwrap_or(false);
                    if !ncm_lyrics.is_empty() && (!hw_has_word_lyrics || ncm_has_word_lyrics) {
                        obj.insert("lyrics".into(), json!(to_frontend_lyrics(ncm_lyrics)));
                    }
                }
                if !song_id.is_empty() {
                    stream_resolve_cache().insert(
                        cache_key,
                        hw_resolved.clone(),
                        estimate_json_bytes(&hw_resolved),
                    );
                }
                return Ok(hw_resolved);
            }
        }
    }

    // 3. Official public 30s NetEase trial stream (transparently flagged as preview/trial)
    if !direct_url.is_empty() {
        let stream_url = format!(
            "http://127.0.0.1:{}/api/huawei/stream?url={}",
            active_bridge_port(),
            url_encode_param(&direct_url)
        );
        return Ok(json!({
            "ok": true,
            "contentCode": song_id,
            "streamUrl": stream_url,
            "rawStreamUrl": direct_url,
            "quality": "standard",
            "formatLabel": "网易云试听片段",
            "fee": fee,
            "isVip": true,
            "isTrial": true,
            "isPreview": true,
            "resolvedSource": "netease",
            "resolvedBy": "netease",
            "lyrics": to_frontend_lyrics(ncm_lyrics),
        }));
    }

    Err("该网易云曲目为 VIP 专享，连接已授权的华为音乐 VIP、WebDAV 或本地无损曲库后可自动回退播放全曲".into())
}
