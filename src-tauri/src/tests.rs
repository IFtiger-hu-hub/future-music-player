use crate::bridge::streaming::parse_http_byte_range;
use crate::bridge::{is_allowed_webdav_url, normalize_netease_track, parse_webdav_propfind_xml};
use crate::cache::ByteBoundedLruCache;
use crate::cover_cache::is_disallowed_ip;
use crate::db::{AlbumDto, ArtistDto, LibraryDb, SourceTrackInput};
use crate::huawei::*;
use crate::local_scanner;
use crate::lyrics::*;
use crate::matcher::*;
use crate::plugin_host::*;
use std::fs;
use std::net::IpAddr;
use url::Url;

#[test]
fn test_sqlite_23_tables_and_favorites_invariants() {
    let db = LibraryDb::open_in_memory().expect("open in-memory sqlite");
    let count = db.table_count().expect("table count");
    assert_eq!(count, 23, "must create all 23 tables from ASTRA schema");

    let hw_acc = db
        .upsert_account(
            "huawei",
            "sns_hash_demo",
            "HUAWEI ID DemoUser",
            "logged_in",
            1731110400000,
        )
        .expect("upsert huawei account");

    let ncm_acc = db
        .upsert_account(
            "netease",
            "ncm_hash_001",
            "NetEase User",
            "logged_in",
            1731110400000,
        )
        .expect("upsert netease account");

    let hw_track = SourceTrackInput {
        source: "huawei".into(),
        source_track_id: "hw_9981203".into(),
        title: "晚风心里吹".into(),
        artists: vec![ArtistDto {
            id: "ar_1".into(),
            name: "阿梨粤".into(),
        }],
        album: Some(AlbumDto {
            id: "al_1".into(),
            title: "晚风心里吹".into(),
        }),
        duration_ms: Some(221_000),
        cover_url: "https://img.dbankcdn.cn/cover1.jpg".into(),
        access: "full".into(),
        quality: "lossless".into(),
    };

    let ncm_same_track = SourceTrackInput {
        source: "netease".into(),
        source_track_id: "ncm_185924".into(),
        title: "晚风心里吹 (Studio)".into(),
        artists: vec![ArtistDto {
            id: "ar_ncm".into(),
            name: "阿梨粤".into(),
        }],
        album: Some(AlbumDto {
            id: "al_ncm".into(),
            title: "晚风心里吹".into(),
        }),
        duration_ms: Some(221_000),
        cover_url: "".into(),
        access: "full".into(),
        quality: "lossless".into(),
    };

    let trk1 = db
        .upsert_track_and_binding(
            &hw_acc,
            "favorites",
            "huawei:fav",
            &hw_track,
            1731110401000,
        )
        .expect("upsert hw track");
    let trk2 = db
        .upsert_track_and_binding(
            &ncm_acc,
            "favorites",
            "netease:fav",
            &ncm_same_track,
            1731110402000,
        )
        .expect("upsert ncm track");

    assert_eq!(
        trk1, trk2,
        "same recording from Huawei and NetEase must mount onto one canonical track row"
    );

    db.add_favorite(&trk1, 1731110403000)
        .expect("add to local favorites");

    db.deactivate_origin("favorites", "huawei:fav", 1731110409000)
        .expect("deactivate origin");

    let favs = db.list_favorites().expect("list favorites");
    assert_eq!(
        favs.len(),
        1,
        "local favorite must survive remote origin deactivation"
    );
    assert_eq!(
        favs[0].sources,
        vec!["huawei".to_string(), "netease".to_string()]
    );
}

#[test]
fn test_merge_tracks_and_undo_merge_audit() {
    let db = LibraryDb::open_in_memory().expect("open db");
    let acc = db
        .upsert_account("local", "disk", "Local Disk", "logged_in", 1000)
        .unwrap();

    let t_a = db
        .upsert_track_and_binding(
            &acc,
            "local",
            "disk:1",
            &SourceTrackInput {
                source: "local".into(),
                source_track_id: "loc_1".into(),
                title: "富士山下".into(),
                artists: vec![ArtistDto {
                    id: "".into(),
                    name: "陈奕迅".into(),
                }],
                album: None,
                duration_ms: Some(259_000),
                cover_url: "".into(),
                access: "full".into(),
                quality: "lossless".into(),
            },
            1000,
        )
        .unwrap();

    let t_b = db
        .upsert_track_and_binding(
            &acc,
            "local",
            "disk:2",
            &SourceTrackInput {
                source: "local".into(),
                source_track_id: "loc_2".into(),
                title: "Sorrow Beneath Mt. Fuji".into(),
                artists: vec![ArtistDto {
                    id: "".into(),
                    name: "Eason Chan".into(),
                }],
                album: None,
                duration_ms: Some(259_000),
                cover_url: "".into(),
                access: "full".into(),
                quality: "lossless".into(),
            },
            1001,
        )
        .unwrap();

    assert_ne!(t_a, t_b);
    db.add_favorite(&t_a, 1002).unwrap();
    db.add_favorite(&t_b, 1003).unwrap();

    let merge_id = db.merge_tracks(&t_a, &t_b, "jev", 0.94, 2000).unwrap();
    assert_eq!(db.resolve_track_id(&t_b).unwrap(), t_a);
    assert_eq!(db.list_favorites().unwrap().len(), 1);

    db.undo_merge(&merge_id, 3000).unwrap();
    assert_eq!(db.resolve_track_id(&t_b).unwrap(), t_b);
    assert_eq!(db.list_favorites().unwrap().len(), 2);
}

#[test]
fn test_huawei_oauth_pkce_digest_preview_and_vault_crypto() {
    let mut attempt = AuthAttempt::new_deterministic("verifier_secret_123456", "state_xyz", 1000);
    let auth_url = attempt.authorize_url();
    assert!(auth_url.starts_with(AUTHORIZE_ENDPOINT));
    assert!(auth_url.contains("client_id=101444301"));
    assert!(auth_url.contains("redirect_uri=hms%3A%2F%2Fredirect_uri"));
    assert!(auth_url.contains("code_challenge_method=S256"));

    assert!(is_allowed_login_url(
        "https://oauth-login.platform.hicloud.com/oauth2/v3/authorize"
    ));
    assert!(is_allowed_login_url(
        "https://oauth-login1.cloud.huawei.com/oauth2/v3/loginCallback"
    ));
    assert!(!is_allowed_login_url("https://evil.example.com/oauth2"));

    let cb = "hms://redirect_uri?code=auth_code_777&state=state_xyz";
    attempt.accept(cb, 1120).expect("valid callback accepted");
    assert!(attempt.accept(cb, 1121).is_err());

    let form = attempt.take_exchange_form(1125).expect("exchange form");
    assert!(form.contains(&("code".into(), "auth_code_777".into())));
    assert!(form.contains(&("code_verifier".into(), "verifier_secret_123456".into())));

    let digest = build_music_digest_header("mus_tok_888", "2026-11-09T01:00:00Z").unwrap();
    assert!(digest.starts_with("Digest username=app-music-baseline, nonce="));
    assert!(digest.ends_with(", created=2026-11-09T01:00:00Z, token=mus_tok_888"));

    assert!(is_preview_stream(
        "https://music.dbankcdn.cn/preview/track_123.mp3"
    ));
    assert!(!is_preview_stream(
        "https://music.dbankcdn.cn/full/track_123.flac?auditionTime=60"
    ));

    let key = [42u8; 32];
    let sess = MusicSession {
        token: "sec_token_abc".into(),
        sns_user_id: "uid_demo".into(),
        expire_time: "20261231235959".into(),
    };
    let sealed = seal_session(&sess, &key).expect("seal session");
    let opened = open_session(&sealed, &key).expect("open session");
    assert_eq!(opened, sess);

    let wrong_key = [7u8; 32];
    assert!(open_session(&sealed, &wrong_key).is_err());
}

#[test]
fn test_hmrc_and_ttml_word_by_word_lyrics_parser() {
    let hmrc_cantonese =
        "[1200,4800]<0,600>愿<600,1100>晚风<1700,1400>将我吹 ^jyun6 maan5 fung1 zoeng1 ngo5 ceoi1";
    let lines = parse_hmrc(hmrc_cantonese);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].time_ms, 1200);
    assert_eq!(lines[0].text, "愿晚风将我吹");
    assert_eq!(
        lines[0].romanization.as_deref(),
        Some("jyun6 maan5 fung1 zoeng1 ngo5 ceoi1")
    );
    assert_eq!(lines[0].words.len(), 3);
    assert_eq!(lines[0].words[1].text, "晚风");
    assert_eq!(lines[0].words[1].start_ms, 1800);

    let hmrc_foreign = "[0,5000]<0,1200>Группа <1200,1800>крови ^<0,500>血<500,500>型";
    let f_lines = parse_hmrc(hmrc_foreign);
    assert_eq!(f_lines.len(), 1);
    assert_eq!(f_lines[0].translation.as_deref(), Some("血型"));
    assert!(f_lines[0].romanization.is_none());

    let ttml_doc = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
      <body>
        <div>
          <p begin="10.0s" dur="4.0s">
            <span begin="0.5s" dur="1.0s">星河</span>
            <span begin="1.5s" dur="2.0s">万里</span>
            <span ttm:role="x-translation">Vast Galaxy</span>
            <span ttm:role="x-roman">sing1 ho4 maan6 leoi5</span>
          </p>
        </div>
      </body>
    </tt>"#;
    let t_lines = parse_ttml(ttml_doc).expect("valid TTML");
    assert_eq!(t_lines.len(), 1);
    assert_eq!(t_lines[0].time_ms, 10_000);
    assert_eq!(t_lines[0].end_ms, 14_000);
    assert_eq!(t_lines[0].words.len(), 2);
    assert_eq!(t_lines[0].words[0].start_ms, 10_500);
    assert_eq!(t_lines[0].words[1].end_ms, 13_500);
    assert_eq!(t_lines[0].translation.as_deref(), Some("Vast Galaxy"));
    assert_eq!(
        t_lines[0].romanization.as_deref(),
        Some("sing1 ho4 maan6 leoi5")
    );

    let seq_ttml = r#"<tt timeContainer="seq"><body><p begin="0s" dur="2s">No</p></body></tt>"#;
    assert!(parse_ttml(seq_ttml).is_err());
}

#[test]
fn test_two_stage_matcher_and_stdio_json_rpc_framing() {
    let policy = MatchPolicy::default();
    let studio = TrackProbe {
        source: "huawei".into(),
        id: "1".into(),
        title: "晴天".into(),
        artists: vec!["周杰伦".into()],
        album: Some("叶惠美".into()),
        duration_seconds: Some(269.0),
        version: detect_version(&["晴天"]),
    };
    let studio_ncm = TrackProbe {
        source: "netease".into(),
        id: "2".into(),
        title: "晴天".into(),
        artists: vec!["周杰伦".into()],
        album: Some("叶惠美".into()),
        duration_seconds: Some(269.5),
        version: detect_version(&["晴天"]),
    };
    let live_cut = TrackProbe {
        source: "qq".into(),
        id: "3".into(),
        title: "晴天 (Live)".into(),
        artists: vec!["周杰伦".into()],
        album: Some("The One 演唱会".into()),
        duration_seconds: Some(269.0),
        version: detect_version(&["晴天 (Live)"]),
    };

    let v_same = decide(&studio, &studio_ncm, &policy);
    assert!(v_same.same);
    assert_eq!(v_same.band, Band::Similar);

    let v_live = decide(&studio, &live_cut, &policy);
    assert!(!v_live.same);
    assert_eq!(v_live.reason, "version-mismatch");

    let req1 = build_initialize_request("huawei");
    let req2 = RpcMessage {
        jsonrpc: "2.0".into(),
        id: Some(serde_json::json!("h:2")),
        method: Some("source.catalog.search".into()),
        params: Some(serde_json::json!({ "query": "富士山下", "limit": 50 })),
        result: None,
        error: None,
    };
    let mut wire = encode_frame(&req1).unwrap();
    wire.extend_from_slice(&encode_frame(&req2).unwrap());

    let decoded = decode_frames_from_slice(&wire).expect("decode two concatenated frames");
    assert_eq!(decoded.len(), 2);
    assert_eq!(decoded[0].method.as_deref(), Some("initialize"));
    assert_eq!(decoded[1].method.as_deref(), Some("source.catalog.search"));
}

#[test]
fn test_local_audio_directory_scanner() {
    let tmp_dir = std::env::temp_dir().join("future_music_test_scan");
    let _ = fs::remove_dir_all(&tmp_dir);
    fs::create_dir_all(&tmp_dir).unwrap();

    let sample_file = tmp_dir.join("陈奕迅 - 富士山下.flac");
    fs::write(
        &sample_file,
        b"fLaC_mock_lossless_header_bytes_for_fingerprint",
    )
    .unwrap();

    let summary = local_scanner::scan_local_directory(&tmp_dir).expect("scan temp dir");
    assert_eq!(summary.scanned_files, 1);
    assert_eq!(summary.imported_tracks.len(), 1);
    assert_eq!(summary.imported_tracks[0].title, "富士山下");
    assert_eq!(summary.imported_tracks[0].artists[0].name, "陈奕迅");
    assert_eq!(summary.imported_tracks[0].quality, "lossless");

    let _ = fs::remove_dir_all(&tmp_dir);
}

#[test]
fn test_sqlite_runtime_persistence_roundtrip() {
    let db = LibraryDb::open_in_memory().expect("open in-memory db");
    let tracks = vec![serde_json::json!({
        "id": "hw_track_99001",
        "sourceTrackId": "99001",
        "title": "晚风心里吹",
        "artists": ["阿梨粤"],
        "album": "晚风心里吹",
        "durationSeconds": 215,
        "coverUrl": "https://example.com/music_cover_300x300.webp"
    })];
    let playlists = vec![serde_json::json!({
        "id": "pl_hw_1001",
        "name": "粤语精选",
        "description": "华为云端歌单",
        "coverUrl": "https://example.com/music_cover_300x300.webp",
        "trackCount": 1,
        "trackIds": ["hw_track_99001"]
    })];

    db.persist_huawei_sync("user_1001", &tracks, &playlists, 1710000000000)
        .expect("persist huawei sync");
    db.upsert_local_playlist(
        "pl_local_1",
        "深夜编码歌单",
        "本地自定义",
        &["hw_track_99001".to_string()],
        1710000001000,
    )
    .expect("upsert local playlist");

    let snap = db.load_runtime_snapshot().expect("load runtime snapshot");
    assert_eq!(snap["ok"], true);
    assert_eq!(snap["tracks"].as_array().unwrap().len(), 1);
    assert_eq!(snap["tracks"][0]["title"], "晚风心里吹");
    assert_eq!(snap["playlists"].as_array().unwrap().len(), 2);
}

#[test]
fn test_netease_yrc_lyrics_and_sqlite_sync_roundtrip() {
    let raw_yrc = "[12000,3200](12000,800,0)晴(12800,1200,0)天(14000,1200,0)的雨";
    let yrc_lines = parse_netease_yrc(raw_yrc);
    assert_eq!(yrc_lines.len(), 1);
    assert_eq!(yrc_lines[0].time_ms, 12000);
    assert_eq!(yrc_lines[0].text, "晴天的雨");
    assert_eq!(yrc_lines[0].words.len(), 3);
    assert_eq!(yrc_lines[0].words[1].text, "天");
    assert_eq!(yrc_lines[0].words[1].start_ms, 12800);

    let trans = parse_lrc("[00:12.00]Rain on a sunny day");
    let roma = parse_lrc("[00:12.00]qing tian de yu");
    let merged = merge_lyric_romanizations(merge_lyric_subtitles(yrc_lines, &trans), &roma);
    assert_eq!(
        merged[0].translation.as_deref(),
        Some("Rain on a sunny day")
    );
    assert_eq!(merged[0].romanization.as_deref(), Some("qing tian de yu"));

    let db = LibraryDb::open_in_memory().expect("open in-memory db");
    let ncm_tracks = vec![serde_json::json!({
        "id": "ncm_186016",
        "sourceTrackId": "186016",
        "title": "晴天",
        "artists": ["周杰伦"],
        "album": "叶惠美",
        "durationSeconds": 269,
        "coverUrl": "https://p1.music.126.net/cover.jpg?param=300y300"
    })];
    let ncm_playlists = vec![serde_json::json!({
        "id": "pl_ncm_2218171336",
        "sourcePlaylistId": "2218171336",
        "name": "周杰伦精选",
        "description": "来自网易云音乐歌单",
        "coverUrl": "https://p1.music.126.net/cover.jpg?param=300y300",
        "trackCount": 1,
        "trackIds": ["ncm_186016"],
        "tracks": ncm_tracks
    })];

    db.persist_netease_sync(
        "100001",
        "demo_user",
        &ncm_tracks,
        &ncm_playlists,
        1710000002000,
    )
    .expect("persist netease sync");

    let snap = db.load_runtime_snapshot().expect("load runtime snapshot");
    assert_eq!(snap["ok"], true);
    assert_eq!(snap["tracks"].as_array().unwrap().len(), 1);
    assert_eq!(snap["tracks"][0]["id"], "ncm_186016");
    assert_eq!(snap["playlists"].as_array().unwrap().len(), 1);
    assert_eq!(snap["playlists"][0]["id"], "pl_ncm_2218171336");
    assert_eq!(snap["playlists"][0]["source"], "netease");
}

#[test]
fn test_webdav_persistence_utf8_accounts_and_local_playlist_snapshot() {
    let db = LibraryDb::open_in_memory().expect("open db");
    let acc1 = db
        .upsert_account(
            "webdav",
            "https://192.168.1.10/dav/我的音乐",
            "NAS 1",
            "logged_in",
            1000,
        )
        .expect("utf8 account");
    let acc2 = db
        .upsert_account(
            "webdav",
            "https://192.168.1.20/dav/我的音乐",
            "NAS 2",
            "logged_in",
            1001,
        )
        .expect("second host account");
    assert_ne!(acc1, acc2);

    let webdav_track = SourceTrackInput {
        source: "webdav".into(),
        source_track_id: "https://192.168.1.10/dav/test.flac".into(),
        title: "夜曲".into(),
        artists: vec![ArtistDto {
            id: "".into(),
            name: "周杰伦".into(),
        }],
        album: Some(AlbumDto {
            id: "".into(),
            title: "十一月的萧邦".into(),
        }),
        duration_ms: Some(226_000),
        cover_url: "".into(),
        access: "full".into(),
        quality: "lossless".into(),
    };
    db.persist_webdav_tracks("https://192.168.1.10/dav/", &[webdav_track], 2000)
        .expect("persist_webdav_tracks must pass binding_origins CHECK");

    let local_track = SourceTrackInput {
        source: "local".into(),
        source_track_id: "/home/demo/Music/晴天.flac".into(),
        title: "晴天".into(),
        artists: vec![ArtistDto {
            id: "".into(),
            name: "周杰伦".into(),
        }],
        album: None,
        duration_ms: Some(269_000),
        cover_url: "".into(),
        access: "full".into(),
        quality: "lossless".into(),
    };
    db.persist_local_tracks(&[local_track], 2001).unwrap();
    db.upsert_local_playlist(
        "pl_local_demo",
        "本地测试歌单",
        "local test",
        &["local_/home/demo/Music/晴天.flac".to_string()],
        2002,
    )
    .unwrap();

    let snap = db.load_runtime_snapshot().unwrap();
    assert_eq!(
        db.list_favorites().unwrap().len(),
        0,
        "webdav/local scan must not pollute favorites"
    );
    let pls = snap["playlists"].as_array().unwrap();
    let dav_pl = pls.iter().find(|p| p["id"] == "pl_webdav_root").unwrap();
    assert_eq!(dav_pl["trackIds"].as_array().unwrap().len(), 1);
    let loc_pl = pls.iter().find(|p| p["id"] == "pl_local_demo").unwrap();
    assert_eq!(
        loc_pl["trackIds"][0].as_str().unwrap(),
        "local_/home/demo/Music/晴天.flac"
    );
}

#[test]
fn test_lyrics_and_matcher_regression_guards() {
    let yrc = "[1000,3000](1000,500,0)Hello (1500,700,0)(oh) (2200,800,0)world";
    let lines = parse_netease_yrc(yrc);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].text, "Hello (oh) world");

    let hmrc = "[1000,2000]<0,500>1<2 <500,500>ok\n[inf,1000]<0,500>bad";
    let h_lines = parse_hmrc(hmrc);
    assert_eq!(h_lines.len(), 1);
    assert_eq!(h_lines[0].text, "1<2 ok");

    let lrc = "[offset:100]\n[01:23:45]Test line";
    let l_lines = parse_lrc(lrc);
    assert_eq!(l_lines.len(), 1);
    assert_eq!(l_lines[0].time_ms, 83_550);

    let v_alive = detect_version(&["Alive"]);
    assert!(!v_alive.live);
    assert_eq!(clean_title("Alive"), "alive");
    assert_eq!(clean_title("Demons"), "demons");
    assert_eq!(clean_title("Discover"), "discover");
    assert_eq!(clean_title("Recovery"), "recovery");
    assert_eq!(clean_title("【我推的孩子】"), "我推的孩子");

    let dup = b"Content-Length: 5\r\nContent-Length: 5\r\n\r\nhello";
    assert!(decode_frames_from_slice(dup).is_err());
}

#[test]
fn test_byte_bounded_lru_cache_eviction_and_ssrf_guards() {
    let cache: ByteBoundedLruCache<String> = ByteBoundedLruCache::new(3, 100, None);
    // Single item larger than max_bytes (100) must be rejected without evicting anything
    assert!(!cache.insert("huge".into(), "x".repeat(200), 200));
    assert_eq!(cache.stats().entries, 0);

    assert!(cache.insert("k1".into(), "v1".into(), 30)); // weight 32
    assert!(cache.insert("k2".into(), "v2".into(), 30)); // weight 32 -> total 64
    assert!(cache.insert("k3".into(), "v3".into(), 30)); // weight 32 -> total 96
    assert_eq!(cache.stats().entries, 3);
    assert_eq!(cache.stats().total_bytes, 96);

    // Touch k1 so k2 becomes the oldest
    assert_eq!(cache.get("k1").as_deref(), Some("v1"));

    // Inserting k4 (weight 42) exceeds 100-byte cap -> evicts k2 (and k3 if needed)
    assert!(cache.insert("k4".into(), "v4".into(), 40));
    assert!(cache.stats().total_bytes <= 100);
    assert!(cache.stats().entries <= 3);
    assert!(cache.get("k2").is_none(), "LRU entry k2 must be evicted");
    assert_eq!(cache.get("k1").as_deref(), Some("v1"));
    assert_eq!(cache.get("k4").as_deref(), Some("v4"));

    cache.remove_prefix("k1");
    assert!(cache.get("k1").is_none());

    // IPv4-mapped IPv6 loopback SSRF protection check
    let mapped_loopback: IpAddr = "::ffff:127.0.0.1".parse().unwrap();
    assert!(is_disallowed_ip(mapped_loopback));
    let public_ip: IpAddr = "1.1.1.1".parse().unwrap();
    assert!(!is_disallowed_ip(public_ip));
}

#[test]
fn test_incremental_local_scanner_and_lrc_sidecar_detection() {
    let tmp_dir = std::env::temp_dir().join("future_music_test_incremental_lrc");
    let _ = fs::remove_dir_all(&tmp_dir);
    fs::create_dir_all(&tmp_dir).unwrap();

    let flac_path = tmp_dir.join("周杰伦 - 晴天.flac");
    let lrc_path = tmp_dir.join("周杰伦 - 晴天.lrc");
    fs::write(&flac_path, b"fLaC_mock_lossless_stream").unwrap();
    // Include UTF-8 BOM to verify BOM-safe sidecar decoding
    fs::write(
        &lrc_path,
        "\u{FEFF}[00:12.00]故事的小黄花\n[00:16.50]从出生那年就飘着\n",
    )
    .unwrap();

    let db = LibraryDb::open_in_memory().unwrap();
    let known_empty = db.load_local_incremental_cache().unwrap();
    assert!(known_empty.is_empty());

    let first_scan =
        local_scanner::scan_local_directory_incremental(&tmp_dir, &known_empty, |_| {}).unwrap();
    assert_eq!(first_scan.scanned_files, 1);
    assert_eq!(first_scan.sidecar_lyrics_found, 1);
    assert_eq!(first_scan.cached_hits, 0);

    let parsed_sidecar = local_scanner::load_sidecar_or_embedded_lyrics(&flac_path);
    assert_eq!(parsed_sidecar.len(), 2);
    assert_eq!(parsed_sidecar[0].text, "故事的小黄花");

    db.persist_local_tracks_incremental(
        &first_scan.imported_tracks,
        &first_scan.stat_digests,
        &first_scan.tracks_with_sidecar_lrc,
        5000,
    )
    .unwrap();

    // Second scan must hit incremental stat_v1 cache in O(1)
    let known_populated = db.load_local_incremental_cache().unwrap();
    assert_eq!(known_populated.len(), 1);
    let second_scan =
        local_scanner::scan_local_directory_incremental(&tmp_dir, &known_populated, |_| {})
            .unwrap();
    assert_eq!(second_scan.cached_hits, 1);
    assert_eq!(second_scan.sidecar_lyrics_found, 1);

    let snap = db.load_runtime_snapshot().unwrap();
    assert_eq!(snap["tracks"][0]["hasSidecarLrc"], true);

    let _ = fs::remove_dir_all(&tmp_dir);
}

#[test]
fn test_webdav_propfind_xml_compatibility_and_range_parser() {
    // Simulates NAS behind HTTPS reverse proxy returning internal http:// hrefs + Jianguoyun/Synology tags
    let base = Url::parse("https://nas.example.com:8443/dav/Music/").unwrap();
    let xml = r#"<?xml version="1.0" encoding="utf-8"?>
    <D:multistatus xmlns:D="DAV:">
      <D:response>
        <D:href>/dav/Music/</D:href>
        <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
      </D:response>
      <D:response>
        <D:href>http://internal-nas:5005/dav/Music/%E9%99%88%E5%A5%95%E8%BF%85%20-%20%E5%AF%8C%E5%A3%AB%E5%B1%B1%E4%B8%8B.flac</D:href>
        <D:propstat><D:prop><D:resourcetype/><D:getcontentlength>32500000</D:getcontentlength></D:prop></D:propstat>
      </D:response>
      <D:response>
        <D:href>/dav/Music/Lossless</D:href>
        <D:propstat><D:prop><D:getcontenttype>httpd/unix-directory</D:getcontenttype></D:prop></D:propstat>
      </D:response>
    </D:multistatus>"#;

    let items = parse_webdav_propfind_xml(xml, &base);
    assert_eq!(items.len(), 2);
    assert!(!items[0].is_dir);
    assert!(items[0]
        .full_url
        .starts_with("https://nas.example.com:8443/dav/Music/"));
    assert!(is_allowed_webdav_url(&items[0].full_url, base.as_str()));
    assert_eq!(items[0].size_bytes, 32_500_000);
    assert!(items[1].is_dir);
    assert!(items[1].full_url.ends_with('/'));

    // HTTP Byte-Range parser checks
    assert_eq!(parse_http_byte_range("bytes=0-1023", 5000), Ok((0, 1023)));
    assert_eq!(parse_http_byte_range("bytes=4000-", 5000), Ok((4000, 4999)));
    assert_eq!(parse_http_byte_range("bytes=-500", 5000), Ok((4500, 4999)));
    assert!(parse_http_byte_range("bytes=5000-5100", 5000).is_err());
}

#[test]
fn test_netease_guest_vip_metadata_and_authorized_fallback_matcher() {
    // 1. NetEase VIP track surfaces isVip=true, isTrial=true, access="preview"
    let vip_song = serde_json::json!({
        "id": 186016,
        "name": "晴天",
        "ar": [{ "name": "周杰伦" }],
        "al": { "name": "叶惠美", "picUrl": "http://p1.music.126.net/abc.jpg" },
        "dt": 269000,
        "fee": 1
    });
    let norm_vip = normalize_netease_track(&vip_song).unwrap();
    assert_eq!(norm_vip["isVip"], true);
    assert_eq!(norm_vip["isTrial"], true);
    assert_eq!(norm_vip["fee"], 1);
    assert_eq!(norm_vip["access"], "preview");

    // Free track surfaces isVip=false, isTrial=false, access="full"
    let free_song = serde_json::json!({
        "id": 10001,
        "name": "独立音乐",
        "ar": [{ "name": "独立乐队" }],
        "al": { "name": "Demo" },
        "dt": 200000,
        "fee": 0
    });
    let norm_free = normalize_netease_track(&free_song).unwrap();
    assert_eq!(norm_free["isVip"], false);
    assert_eq!(norm_free["isTrial"], false);
    assert_eq!(norm_free["access"], "full");

    // 2. Authorized cross-source fallback resolution via SQLite + matcher.rs
    let db = LibraryDb::open_in_memory().unwrap();
    db.persist_webdav_tracks(
        "https://nas.local/dav/Music/",
        &[SourceTrackInput {
            source: "webdav".into(),
            source_track_id: "https://nas.local/dav/Music/周杰伦 - 晴天.flac".into(),
            title: "晴天".into(),
            artists: vec![ArtistDto {
                id: "".into(),
                name: "周杰伦".into(),
            }],
            album: Some(AlbumDto {
                id: "".into(),
                title: "叶惠美".into(),
            }),
            duration_ms: Some(269_000),
            cover_url: "".into(),
            access: "full".into(),
            quality: "lossless".into(),
        }],
        1000,
    )
    .unwrap();

    // Studio request must match authorized WebDAV lossless track
    let matched = db
        .find_authorized_fallback_match("晴天", "周杰伦", Some(269.0))
        .expect("must find authorized WebDAV lossless match");
    assert_eq!(matched.source, "webdav");
    assert_eq!(matched.quality, "lossless");

    // Live request must NOT match Studio track (strict version safety)
    assert!(
        db.find_authorized_fallback_match("晴天 (Live)", "周杰伦", Some(269.0))
            .is_none(),
        "Live version must never fall back to incompatible Studio version"
    );
}
