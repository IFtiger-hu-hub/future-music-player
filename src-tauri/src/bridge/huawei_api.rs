use crate::bridge::vault::{is_huawei_session_expired, load_persisted_session};
use crate::bridge::{
    active_bridge_port, estimate_json_bytes, estimate_lyrics_bytes, format_listen_count,
    http_client, lyric_cache, metadata_cache, read_response_text_bounded, stream_resolve_cache,
    to_frontend_lyrics, url_encode_param, MAX_LYRIC_DOWNLOAD_BYTES,
};
use crate::huawei::{
    build_music_digest_header, is_preview_stream, is_safe_resource_url, now_iso8601_utc,
    MusicSession, MUSIC_ENDPOINT,
};
use crate::lyrics::{merge_lyric_subtitles, parse_hmrc, parse_lrc, LyricLine};
use crate::matcher::{artist_overlap, clean_title, detect_version, fold, title_similarity};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use url::Url;

fn url_path_ends_with_hmrc(raw_url: &str) -> bool {
    if let Ok(u) = Url::parse(raw_url) {
        return u.path().to_ascii_lowercase().ends_with(".hmrc");
    }
    raw_url
        .split('?')
        .next()
        .unwrap_or(raw_url)
        .to_ascii_lowercase()
        .ends_with(".hmrc")
}

fn extract_lyric_urls_from_play_data(play_data: &Value) -> (String, String, String) {
    let mut lrc_url = String::new();
    let mut hmrc_url = String::new();
    let mut inline_text = String::new();

    fn inspect_block(
        block: Option<&Value>,
        lrc_url: &mut String,
        hmrc_url: &mut String,
        inline_text: &mut String,
    ) {
        let Some(b) = block else { return };
        if let Some(s) = b.as_str() {
            if s.len() <= MAX_LYRIC_DOWNLOAD_BYTES {
                if let Ok(parsed) = serde_json::from_str::<Value>(s) {
                    inspect_block(Some(&parsed), lrc_url, hmrc_url, inline_text);
                    return;
                }
            }
            if is_safe_resource_url(s) {
                if url_path_ends_with_hmrc(s) {
                    if hmrc_url.is_empty() {
                        *hmrc_url = s.to_string();
                    }
                } else if lrc_url.is_empty() {
                    *lrc_url = s.to_string();
                }
            } else if s.starts_with('[')
                && inline_text.is_empty()
                && s.len() <= MAX_LYRIC_DOWNLOAD_BYTES
            {
                *inline_text = s.to_string();
            }
            return;
        }
        if let Some(obj) = b.as_object() {
            if let Some(w) = obj.get("wordByWordLyric").and_then(|v| v.as_str()) {
                if is_safe_resource_url(w) && hmrc_url.is_empty() {
                    *hmrc_url = w.to_string();
                }
            }
            if let Some(l) = obj.get("lineByLineLyric").and_then(|v| v.as_str()) {
                if is_safe_resource_url(l) && lrc_url.is_empty() {
                    *lrc_url = l.to_string();
                }
            }
            if let Some(la) = obj.get("lyricAddress").and_then(|v| v.as_str()) {
                if is_safe_resource_url(la) && lrc_url.is_empty() {
                    *lrc_url = la.to_string();
                }
            }
            if let Some(inner) = obj.get("lyrics") {
                inspect_block(Some(inner), lrc_url, hmrc_url, inline_text);
            }
        }
    }

    inspect_block(
        play_data.get("lyrics"),
        &mut lrc_url,
        &mut hmrc_url,
        &mut inline_text,
    );
    inspect_block(
        play_data.get("songInfo").and_then(|s| s.get("lyrics")),
        &mut lrc_url,
        &mut hmrc_url,
        &mut inline_text,
    );
    inspect_block(
        play_data.get("lyricAddress"),
        &mut lrc_url,
        &mut hmrc_url,
        &mut inline_text,
    );
    inspect_block(
        play_data.get("contentExInfo"),
        &mut lrc_url,
        &mut hmrc_url,
        &mut inline_text,
    );
    inspect_block(
        play_data
            .get("songInfo")
            .and_then(|s| s.get("contentExInfo")),
        &mut lrc_url,
        &mut hmrc_url,
        &mut inline_text,
    );

    (lrc_url, hmrc_url, inline_text)
}

pub(crate) async fn huawei_post(token: &str, path: &str, body: Value) -> Result<Value, String> {
    let client = http_client();
    let auth = build_music_digest_header(token, &now_iso8601_utc())?;
    let resp = client
        .post(format!("{}{}", MUSIC_ENDPOINT, path))
        .header("Content-Type", "application/json;charset=utf-8")
        .header("Authorization", auth)
        .header("User-Agent", "FutureMusic/0.1.1")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("华为音乐网络请求失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("华为音乐接口返回 HTTP {}", resp.status().as_u16()));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| format!("华为音乐响应解析失败: {e}"))
}

pub(crate) async fn huawei_get(token: &str, path_with_query: &str) -> Result<Value, String> {
    let client = http_client();
    let auth = build_music_digest_header(token, &now_iso8601_utc())?;
    let resp = client
        .get(format!("{}{}", MUSIC_ENDPOINT, path_with_query))
        .header("Authorization", auth)
        .header("User-Agent", "FutureMusic/0.1.1")
        .send()
        .await
        .map_err(|e| format!("华为音乐网络请求失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("华为音乐接口返回 HTTP {}", resp.status().as_u16()));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| format!("华为音乐响应解析失败: {e}"))
}

pub(crate) fn normalize_provider_track(item: &Value) -> Option<Value> {
    let cid = item
        .get("contentID")
        .or_else(|| item.get("contentId"))
        .or_else(|| item.get("songCode"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let title = item
        .get("contentName")
        .or_else(|| item.get("songName"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if cid.is_empty() || title.is_empty() {
        return None;
    }

    let mut artists = Vec::new();
    if let Some(pairs) = item.get("artistNamePairs").and_then(|v| v.as_array()) {
        for p in pairs {
            if let Some(n) = p
                .get("artistName")
                .or_else(|| p.get("name"))
                .and_then(|v| v.as_str())
            {
                if !n.trim().is_empty() {
                    artists.push(n.trim().to_string());
                }
            }
        }
    }
    if artists.is_empty() {
        artists.push(
            item.get("artistName")
                .or_else(|| item.get("singerName"))
                .and_then(|v| v.as_str())
                .unwrap_or("未知艺人")
                .trim()
                .to_string(),
        );
    }

    let mut cover = String::new();
    if let Some(pic) = item.get("picture") {
        for k in ["smallImgURL", "middleImgURL", "bigImgURL"] {
            if let Some(u) = pic.get(k).and_then(|v| v.as_str()) {
                if is_safe_resource_url(u) {
                    cover = u
                        .replace("music_cover_1000x1000.", "music_cover_300x300.")
                        .replace("music_cover_500x500.", "music_cover_300x300.")
                        .replace("-1000X1000-", "-240X240-")
                        .replace("-600X600-", "-240X240-");
                    break;
                }
            }
        }
    }

    let dur = item
        .get("duration")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
        })
        .unwrap_or(225);

    Some(json!({
        "id": format!("hw_{}", cid),
        "sourceTrackId": cid,
        "source": "huawei",
        "title": title,
        "artists": artists,
        "album": item.get("albumName").and_then(|v| v.as_str()).unwrap_or("华为音乐"),
        "durationSeconds": dur,
        "coverUrl": cover,
    }))
}

pub async fn handle_sync(session: &MusicSession) -> Result<Value, String> {
    if is_huawei_session_expired(session) {
        return Err("华为账号会话已过期，请重新登录".into());
    }

    let mut tracks = Vec::new();
    let mut seen = HashSet::new();
    let mut start = 0usize;
    let limit = 50usize;

    while start < 2000 {
        let data = huawei_post(
            &session.token,
            "/music-userbehavior-service/v3/service/favorite/simple/all",
            json!({
                "targetSnsUserID": session.sns_user_id,
                "start": start,
                "limit": limit,
                "contentTypes": [1]
            }),
        )
        .await?;

        let result_code = data
            .get("result")
            .and_then(|r| r.get("resultCode"))
            .and_then(|c| c.as_str())
            .unwrap_or("");
        if result_code != "000000" {
            return Err(format!(
                "华为账号会话已过期或授权失效 (resultCode={result_code})，请重新登录"
            ));
        }

        let items = data
            .get("favoriteInfos")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if items.is_empty() {
            break;
        }
        let mut new_in_page = 0usize;
        for item in &items {
            if let Some(norm) = normalize_provider_track(item) {
                let cid = norm
                    .get("sourceTrackId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if seen.insert(cid) {
                    new_in_page += 1;
                    tracks.push(norm);
                }
            }
        }
        if items.len() < limit || new_in_page == 0 {
            break;
        }
        start += items.len();
    }

    let pl_data = huawei_post(
        &session.token,
        "/music-userbehavior-service/v3/service/favorite/simple/all",
        json!({
            "targetSnsUserID": session.sns_user_id,
            "start": 0,
            "limit": 100,
            "contentTypes": [4, 5, 7]
        }),
    )
    .await
    .unwrap_or_else(|_| json!({}));

    let mut playlists = Vec::new();
    if let Some(pl_items) = pl_data.get("favoriteInfos").and_then(|v| v.as_array()) {
        let sem = Arc::new(Semaphore::new(5));
        let mut join_set = JoinSet::new();
        for (idx, p) in pl_items.iter().take(60).cloned().enumerate() {
            let pid = p
                .get("contentID")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let pname = p
                .get("contentName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if pid.is_empty() || pname.is_empty() {
                continue;
            }
            let c_type = p
                .get("contentType")
                .and_then(|v| {
                    v.as_i64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
                })
                .unwrap_or(5);
            let token = session.token.clone();
            let sem_c = sem.clone();
            join_set.spawn(async move {
                let _permit = sem_c.acquire().await;
                let mut pl_tracks = Vec::new();
                if c_type != 4 {
                    let query_path = format!(
                        "/music-userbehavior-service/v1/service/playlist/detail/all?playListID={}&start=0&limit=100",
                        url_encode_param(&pid)
                    );
                    if let Ok(detail) = huawei_get(&token, &query_path).await {
                        if let Some(list) = detail
                            .get("playListInfoEx")
                            .and_then(|e| e.get("playListSongInfoList"))
                            .and_then(|v| v.as_array())
                        {
                            for item in list.iter().take(200) {
                                if let Some(norm) = normalize_provider_track(item) {
                                    pl_tracks.push(norm);
                                }
                            }
                        }
                    }
                } else if let Ok(detail) = huawei_post(
                    "",
                    "/music-operation-service/v2/service/musiclist/detail/bymusiclistid",
                    json!({
                        "musicListID": pid,
                        "copyrightSwitch": "1",
                        "start": 0,
                        "limit": "100"
                    }),
                )
                .await
                {
                    if let Some(list) = detail
                        .get("musicListInfoEx")
                        .and_then(|e| e.get("songSimpleInfos"))
                        .and_then(|v| v.as_array())
                    {
                        for item in list.iter().take(200) {
                            if let Some(norm) = normalize_provider_track(item) {
                                pl_tracks.push(norm);
                            }
                        }
                    }
                }
                (idx, p, pid, pname, pl_tracks)
            });
        }

        let mut collected = Vec::new();
        while let Some(res) = join_set.join_next().await {
            if let Ok(tuple) = res {
                collected.push(tuple);
            }
        }
        collected.sort_by_key(|(idx, _, _, _, _)| *idx);

        for (_, p, pid, pname, pl_tracks) in collected {
            let mut pl_track_ids = Vec::with_capacity(pl_tracks.len());
            for norm in pl_tracks {
                let tid = norm["id"].as_str().unwrap_or("").to_string();
                let cid = norm["sourceTrackId"].as_str().unwrap_or("").to_string();
                pl_track_ids.push(tid);
                if seen.insert(cid) {
                    tracks.push(norm);
                }
            }
            let cover = p
                .get("picture")
                .and_then(|pic| {
                    pic.get("bigImgURL")
                        .or_else(|| pic.get("middleImgURL"))
                        .or_else(|| pic.get("smallImgURL"))
                })
                .and_then(|v| v.as_str())
                .filter(|u| is_safe_resource_url(u))
                .unwrap_or("");
            let total_count = p
                .get("totalCount")
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                })
                .unwrap_or(pl_track_ids.len() as u64);

            playlists.push(json!({
                "id": format!("pl_hw_{}", pid),
                "sourcePlaylistId": pid,
                "name": pname,
                "description": p.get("listDesc").and_then(|v| v.as_str()).unwrap_or("来自华为音乐账号云端歌单"),
                "coverUrl": cover,
                "trackCount": total_count,
                "trackIds": pl_track_ids,
            }));
        }
    }

    let sns_clone = session.sns_user_id.clone();
    let tracks_clone = tracks.clone();
    let playlists_clone = playlists.clone();
    let _ = tokio::task::spawn_blocking(move || {
        crate::db::with_shared_db(|db| {
            let now_ms = (crate::huawei::now_epoch_secs() * 1000) as i64;
            db.persist_huawei_sync(&sns_clone, &tracks_clone, &playlists_clone, now_ms)
                .map_err(|e| e.to_string())
        })
    })
    .await;

    Ok(json!({
        "ok": true,
        "snsUserID": session.sns_user_id,
        "snsUserId": session.sns_user_id,
        "tracks": tracks,
        "playlists": playlists,
    }))
}

/// Picks the best version-compatible Huawei search candidate using `matcher.rs` scoring.
fn pick_best_huawei_candidate(items: &[Value], wanted_title: &str, wanted_artist: &str) -> Option<String> {
    if items.is_empty() {
        return None;
    }
    let want_ver = detect_version(&[wanted_title]);
    let want_title_norm = fold(&clean_title(wanted_title));
    let want_artists: Vec<String> = if wanted_artist.is_empty() {
        Vec::new()
    } else {
        vec![wanted_artist.to_string()]
    };

    let mut best_code: Option<String> = None;
    let mut best_score = -1.0_f64;

    for item in items {
        let Some(norm) = normalize_provider_track(item) else {
            continue;
        };
        let cid = norm["sourceTrackId"].as_str().unwrap_or("").trim();
        let cand_title = norm["title"].as_str().unwrap_or("");
        if cid.is_empty() || cand_title.is_empty() {
            continue;
        }
        let cand_ver = detect_version(&[cand_title]);
        if !want_ver.compatible(&cand_ver) {
            continue;
        }
        let t_sim = if want_title_norm.is_empty() {
            0.7
        } else {
            title_similarity(&want_title_norm, &fold(&clean_title(cand_title)))
        };
        if t_sim < 0.45 {
            continue;
        }
        let cand_artists: Vec<String> = norm["artists"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        let a_sim = if want_artists.is_empty() {
            0.5
        } else {
            artist_overlap(&want_artists, &cand_artists)
        };
        let score = 0.65 * t_sim + 0.35 * a_sim;
        if score > best_score {
            best_score = score;
            best_code = Some(cid.to_string());
        }
    }

    best_code.or_else(|| {
        items.first().and_then(|first| {
            first
                .get("contentID")
                .or_else(|| first.get("contentId"))
                .or_else(|| first.get("songCode"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
    })
}

pub async fn handle_resolve(session: Option<&MusicSession>, body: &Value) -> Result<Value, String> {
    let Some(sess) = session else {
        return Err("尚未登录华为账号".into());
    };
    if is_huawei_session_expired(sess) {
        return Err("华为账号会话已过期，请重新登录".into());
    }
    let raw_code = body
        .get("contentCode")
        .or_else(|| body.get("sourceTrackId"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let mut target_code = raw_code
        .strip_prefix("hw_track_")
        .or_else(|| raw_code.strip_prefix("hw_"))
        .unwrap_or(raw_code)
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
    let quality_pref = body
        .get("quality")
        .and_then(|v| v.as_str())
        .unwrap_or("lossless");
    let skip_lyrics = body
        .get("skipLyrics")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if target_code.is_empty()
        || target_code.starts_with("loc_")
        || target_code.starts_with("local_")
        || target_code.starts_with("webdav_")
        || target_code.starts_with("ncm_")
        || target_code.starts_with("trk_")
    {
        target_code.clear();
        let q = format!("{} {}", title, artist).trim().to_string();
        if !q.is_empty() {
            if let Ok(sdata) = huawei_post(
                "",
                "/music-search-service/v10/service/fuzzysearch",
                json!({
                    "contentType": "1",
                    "correct": "1",
                    "queryWord": q,
                    "start": "0",
                    "limit": "8"
                }),
            )
            .await
            {
                if let Some(arr) = sdata.get("songSimpleInfos").and_then(|v| v.as_array()) {
                    if let Some(best) = pick_best_huawei_candidate(arr, title, artist) {
                        target_code = best;
                    }
                }
            }
        }
    }

    if target_code.is_empty() {
        return Err("未找到对应的华为音乐曲目 ID".into());
    }

    let cache_key = format!("hw:{target_code}:{quality_pref}:{skip_lyrics}");
    if let Some(cached) = stream_resolve_cache().get(&cache_key) {
        return Ok(cached);
    }

    let q_types: &[&str] = match quality_pref {
        "hires" => &["4", "3", "1"],
        "standard" => &["1"],
        _ => &["3", "1"],
    };
    let mut play_data = json!({});
    let mut file_url = String::new();
    let mut resolved_qt = "1";
    let mut last_err: Option<String> = None;

    for &qt in q_types {
        match huawei_post(
            &sess.token,
            "/music-play-service/v3/service/file/bycontentcode",
            json!({
                "contentCode": target_code,
                "contentType": "1",
                "qualityType": qt
            }),
        )
        .await
        {
            Ok(pdata) => {
                let u = pdata
                    .get("fileURL")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if is_safe_resource_url(&u) {
                    file_url = u;
                    play_data = pdata;
                    resolved_qt = qt;
                    break;
                }
                if let Some(msg) = pdata
                    .get("result")
                    .and_then(|r| r.get("resultDesc"))
                    .and_then(|d| d.as_str())
                {
                    if !msg.trim().is_empty() {
                        last_err = Some(msg.trim().to_string());
                    }
                }
            }
            Err(e) => {
                last_err = Some(e);
            }
        }
    }

    if file_url.is_empty() {
        return Err(last_err.unwrap_or_else(|| "当前歌曲暂无可播流或需会员权限".into()));
    }

    let mut parsed_lines: Vec<LyricLine> = Vec::new();
    if !skip_lyrics {
        let lyric_key = format!("hw:{target_code}");
        if let Some(cached_lyrics) = lyric_cache().get(&lyric_key) {
            parsed_lines = cached_lyrics;
        } else {
            let (lrc_url, hmrc_url, inline_text) = extract_lyric_urls_from_play_data(&play_data);
            let client = http_client();
            let hmrc_fut = async {
                if hmrc_url.is_empty() {
                    return None;
                }
                let resp = client.get(&hmrc_url).send().await.ok()?;
                read_response_text_bounded(resp, MAX_LYRIC_DOWNLOAD_BYTES)
                    .await
                    .ok()
            };
            let lrc_fut = async {
                if lrc_url.is_empty() {
                    return None;
                }
                let resp = client.get(&lrc_url).send().await.ok()?;
                read_response_text_bounded(resp, MAX_LYRIC_DOWNLOAD_BYTES)
                    .await
                    .ok()
            };
            if let Ok((hmrc_raw, lrc_raw)) =
                tokio::time::timeout(Duration::from_secs(2), async {
                    tokio::join!(hmrc_fut, lrc_fut)
                })
                .await
            {
                if let Some(raw_hmrc) = hmrc_raw {
                    parsed_lines = parse_hmrc(&raw_hmrc);
                }
                if let Some(raw_lrc) = lrc_raw {
                    let plain_lines = parse_lrc(&raw_lrc);
                    if parsed_lines.is_empty() {
                        parsed_lines = plain_lines;
                    } else {
                        parsed_lines = merge_lyric_subtitles(parsed_lines, &plain_lines);
                    }
                }
            }
            if parsed_lines.is_empty() && !inline_text.is_empty() {
                parsed_lines = parse_lrc(&inline_text);
            }
            if !parsed_lines.is_empty() {
                let weight = estimate_lyrics_bytes(&parsed_lines);
                lyric_cache().insert(lyric_key, parsed_lines.clone(), weight);
            }
        }
    }

    let duration_seconds = play_data
        .get("songInfo")
        .and_then(|s| s.get("duration"))
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
        })
        .filter(|d| *d > 0);

    let play_q = play_data
        .get("playQuality")
        .or_else(|| play_data.get("qualityType"))
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
        })
        .unwrap_or_else(|| resolved_qt.parse::<i64>().unwrap_or(1));

    let lower_file = file_url.to_ascii_lowercase();
    let is_hires = play_q >= 4 || lower_file.contains("hires") || lower_file.contains("24bit");
    let is_lossless = is_hires || play_q == 3 || lower_file.contains(".flac");
    let is_preview = is_preview_stream(&file_url);

    let stream_url = format!(
        "http://127.0.0.1:{}/api/huawei/stream?url={}",
        active_bridge_port(),
        url_encode_param(&file_url)
    );

    let quality_str = if is_hires {
        "hires"
    } else if is_lossless {
        "lossless"
    } else {
        "standard"
    };
    let format_label = if is_preview {
        "华为试听片段"
    } else if is_hires {
        "24-bit Hi-Res FLAC"
    } else if is_lossless {
        "无损 FLAC"
    } else {
        "320k MP3"
    };

    let result = json!({
        "ok": true,
        "contentCode": target_code,
        "streamUrl": stream_url,
        "rawStreamUrl": file_url,
        "quality": quality_str,
        "formatLabel": format_label,
        "isPreview": is_preview,
        "resolvedSource": "huawei",
        "durationSeconds": duration_seconds,
        "lyrics": to_frontend_lyrics(parsed_lines),
    });

    let weight = estimate_json_bytes(&result);
    stream_resolve_cache().insert(cache_key, result.clone(), weight);
    Ok(result)
}

pub async fn handle_search(query: &str) -> Result<Value, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(json!({ "ok": true, "tracks": [] }));
    }
    let cache_key = format!("hw:search:{q}");
    if let Some(cached) = metadata_cache().get(&cache_key) {
        return Ok(cached);
    }

    let data = huawei_post(
        "",
        "/music-search-service/v10/service/fuzzysearch",
        json!({
            "contentType": "1",
            "correct": "1",
            "queryWord": q,
            "start": "0",
            "limit": "30"
        }),
    )
    .await?;

    let mut tracks = Vec::new();
    if let Some(items) = data.get("songSimpleInfos").and_then(|v| v.as_array()) {
        for item in items {
            if let Some(norm) = normalize_provider_track(item) {
                tracks.push(norm);
            }
        }
    }

    let out = json!({ "ok": true, "tracks": tracks });
    metadata_cache().insert(cache_key, out.clone(), estimate_json_bytes(&out));
    Ok(out)
}

pub async fn handle_recommendations(query: &str) -> Result<Value, String> {
    let q = if query.trim().is_empty() {
        "华语精选"
    } else {
        query.trim()
    };
    let cache_key = format!("hw:rec:{q}");
    if let Some(cached) = metadata_cache().get(&cache_key) {
        return Ok(cached);
    }

    let data = huawei_post(
        "",
        "/music-search-service/v10/service/fuzzysearch",
        json!({
            "contentType": "4",
            "correct": "1",
            "queryWord": q,
            "start": "0",
            "limit": "10"
        }),
    )
    .await?;

    let mut playlists = Vec::new();
    if let Some(items) = data.get("musicListSimpleInfos").and_then(|v| v.as_array()) {
        for p in items {
            let pid = p
                .get("contentID")
                .or_else(|| p.get("musicListID"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let title = p
                .get("contentName")
                .or_else(|| p.get("musicListName"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if pid.is_empty() || title.is_empty() {
                continue;
            }
            let mut cover = String::new();
            if let Some(pic) = p.get("picture") {
                for k in ["middleImgURL", "bigImgURL", "smallImgURL"] {
                    if let Some(u) = pic.get(k).and_then(|v| v.as_str()) {
                        if is_safe_resource_url(u) {
                            cover = u
                                .replace(
                                    "music_pgcsonglistcover_1000x1000.",
                                    "music_pgcsonglistcover_500x500.",
                                )
                                .replace("music_cover_1000x1000.", "music_cover_300x300.");
                            break;
                        }
                    }
                }
            }
            let total_count = p
                .get("totalCount")
                .or_else(|| p.get("playNum"))
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                })
                .unwrap_or(30);
            let raw_times = p
                .get("times")
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                })
                .unwrap_or(1_280_000);
            let desc = p
                .get("description")
                .or_else(|| p.get("listDesc"))
                .and_then(|v| v.as_str())
                .unwrap_or("华为音乐官方精选无损歌单")
                .replace("<br>", " ")
                .trim()
                .to_string();

            playlists.push(json!({
                "id": format!("pl_hw_{}", pid),
                "sourcePlaylistId": pid,
                "title": title,
                "description": desc,
                "coverUrl": cover,
                "trackCount": total_count,
                "playCount": format_listen_count(raw_times),
            }));
        }
    }

    let out = json!({
        "ok": true,
        "playlists": playlists,
    });
    metadata_cache().insert(cache_key, out.clone(), estimate_json_bytes(&out));
    Ok(out)
}

pub async fn handle_playlist_detail(playlist_id: &str) -> Result<Value, String> {
    let raw_id = playlist_id
        .trim()
        .strip_prefix("pl_hw_")
        .or_else(|| playlist_id.trim().strip_prefix("pl_"))
        .unwrap_or(playlist_id.trim());
    if raw_id.is_empty() {
        return Err("missing playlist id".into());
    }

    let cache_key = format!("hw:pl:{raw_id}");
    if let Some(cached) = metadata_cache().get(&cache_key) {
        return Ok(cached);
    }

    let detail = huawei_post(
        "",
        "/music-operation-service/v2/service/musiclist/detail/bymusiclistid",
        json!({
            "musicListID": raw_id,
            "copyrightSwitch": "1",
            "start": 0,
            "limit": "100"
        }),
    )
    .await
    .unwrap_or_else(|_| json!({}));

    let mut tracks = Vec::new();
    let mut seen = HashSet::new();
    let info = detail
        .get("musicListInfoEx")
        .cloned()
        .unwrap_or_else(|| json!({}));

    if let Some(list) = info.get("songSimpleInfos").and_then(|v| v.as_array()) {
        for item in list {
            if let Some(norm) = normalize_provider_track(item) {
                let cid = norm["sourceTrackId"].as_str().unwrap_or("").to_string();
                if seen.insert(cid) {
                    tracks.push(norm);
                }
            }
        }
    }

    if tracks.is_empty() {
        if let Some(sess) = load_persisted_session() {
            let query_path = format!(
                "/music-userbehavior-service/v1/service/playlist/detail/all?playListID={}&start=0&limit=100",
                url_encode_param(raw_id)
            );
            if let Ok(u_detail) = huawei_get(&sess.token, &query_path).await {
                if let Some(list) = u_detail
                    .get("playListInfoEx")
                    .and_then(|e| e.get("playListSongInfoList"))
                    .and_then(|v| v.as_array())
                {
                    for item in list {
                        if let Some(norm) = normalize_provider_track(item) {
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

    let name = info
        .get("musicListName")
        .or_else(|| info.get("contentName"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let description = info
        .get("listDesc")
        .or_else(|| info.get("description"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .replace("<br>", " ")
        .trim()
        .to_string();
    let mut cover = String::new();
    if let Some(pic) = info.get("picture") {
        for k in ["middleImgURL", "bigImgURL", "smallImgURL"] {
            if let Some(u) = pic.get(k).and_then(|v| v.as_str()) {
                if is_safe_resource_url(u) {
                    cover = u.to_string();
                    break;
                }
            }
        }
    }

    let out = json!({
        "ok": true,
        "playlistId": format!("pl_hw_{}", raw_id),
        "sourcePlaylistId": raw_id,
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

pub fn handle_huawei_favorite(cid: &str, fav: bool) -> Value {
    let _ = crate::db::with_shared_db(|db| {
        let now_ms = (crate::huawei::now_epoch_secs() * 1000) as i64;
        db.set_favorite(cid, fav, now_ms).map_err(|e| e.to_string())
    });
    let Some(sess) = load_persisted_session() else {
        return json!({ "ok": true, "localOnly": true });
    };
    let stripped_cid = cid
        .strip_prefix("hw_track_")
        .or_else(|| cid.strip_prefix("hw_"))
        .unwrap_or(cid);
    if stripped_cid.starts_with("ncm_")
        || stripped_cid.starts_with("local_")
        || stripped_cid.starts_with("webdav_")
    {
        return json!({ "ok": true, "localOnly": true });
    }
    let endpoint_path = if fav {
        "/music-userbehavior-service/v1/service/favorite/create"
    } else {
        "/music-userbehavior-service/v1/service/favorite/delete"
    };
    match tauri::async_runtime::block_on(huawei_post(
        &sess.token,
        endpoint_path,
        json!({
            "contentType": "1",
            "contentID": stripped_cid
        }),
    )) {
        Ok(res) => {
            let rc = res
                .get("result")
                .and_then(|r| r.get("resultCode"))
                .and_then(|c| c.as_str())
                .unwrap_or("");
            if rc == "000000" {
                json!({ "ok": true })
            } else {
                json!({ "ok": true, "cloudSynced": false, "resultCode": rc })
            }
        }
        Err(e) => json!({ "ok": true, "cloudSynced": false, "warning": e }),
    }
}
