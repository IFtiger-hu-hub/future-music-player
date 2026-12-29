use crate::db::{AlbumDto, ArtistDto, SourceTrackInput};
use crate::lyrics::{parse_hmrc, parse_lrc, parse_netease_yrc, parse_ttml, LyricLine};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::tag::{Accessor, ItemKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use walkdir::WalkDir;

const SUPPORTED_EXTENSIONS: &[&str] = &[
    "flac", "wav", "mp3", "m4a", "ogg", "opus", "aac", "aiff", "aif", "ape", "wv",
];
const SIDECAR_LYRIC_EXTENSIONS: &[&str] = &[
    "hmrc", "HMRC", "ttml", "TTML", "yrc", "YRC", "lrc", "LRC",
];
const MAX_COVER_BYTES: usize = 512 * 1024;
const MAX_SIDECAR_LYRIC_BYTES: usize = 512 * 1024;
const MAX_LOCAL_SCAN_TRACKS: usize = 20_000;
const MAX_DIR_COVER_CACHE_ENTRIES: usize = 128;

#[derive(Debug, Clone)]
pub struct CachedLocalEntry {
    pub stat_digest: String,
    pub track: SourceTrackInput,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalScanSummary {
    pub scanned_files: usize,
    pub skipped_files: usize,
    pub imported_tracks: Vec<SourceTrackInput>,
    #[serde(default)]
    pub sidecar_lyrics_found: usize,
    #[serde(default)]
    pub cached_hits: usize,
    #[serde(skip)]
    pub stat_digests: HashMap<String, String>,
    #[serde(skip)]
    pub tracks_with_sidecar_lrc: HashSet<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalScanProgress {
    pub scanned_files: usize,
    pub imported_count: usize,
    pub current_file: String,
}

pub fn is_supported_audio_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| SUPPORTED_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Detects a sibling lyric sidecar file (`.hmrc`, `.ttml`, `.yrc`, `.lrc`) next to an audio file.
pub fn detect_sidecar_lyric_path(audio_path: &Path) -> Option<PathBuf> {
    let parent = audio_path.parent()?;
    let stem = audio_path.file_stem()?.to_str()?;
    for ext in SIDECAR_LYRIC_EXTENSIONS {
        let candidate = parent.join(format!("{stem}.{ext}"));
        if let Ok(meta) = fs::metadata(&candidate) {
            if meta.is_file() && meta.len() > 0 && (meta.len() as usize) <= MAX_SIDECAR_LYRIC_BYTES {
                return Some(candidate);
            }
        }
    }
    None
}

fn decode_text_bytes_lossy(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) && bytes.len() >= 4 {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) && bytes.len() >= 4 {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    String::from_utf8_lossy(bytes).into_owned()
}

/// Loads and parses a sibling `.hmrc`/`.ttml`/`.yrc`/`.lrc` sidecar file, falling back to
/// embedded `Lyrics` tags inside the audio container when no sidecar file exists.
pub fn load_sidecar_or_embedded_lyrics(audio_path: &Path) -> Vec<LyricLine> {
    if let Some(sidecar) = detect_sidecar_lyric_path(audio_path) {
        if let Ok(mut file) = fs::File::open(&sidecar) {
            let cap = file
                .metadata()
                .map(|m| (m.len() as usize).min(MAX_SIDECAR_LYRIC_BYTES))
                .unwrap_or(4096);
            let mut buf = Vec::with_capacity(cap);
            let mut limited = (&mut file).take(MAX_SIDECAR_LYRIC_BYTES as u64);
            if limited.read_to_end(&mut buf).is_ok() && !buf.is_empty() {
                let text = decode_text_bytes_lossy(&buf);
                let ext = sidecar
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("lrc")
                    .to_ascii_lowercase();
                let parsed = match ext.as_str() {
                    "hmrc" => parse_hmrc(&text),
                    "ttml" => parse_ttml(&text).unwrap_or_default(),
                    "yrc" => parse_netease_yrc(&text),
                    _ => parse_lrc(&text),
                };
                if !parsed.is_empty() {
                    return parsed;
                }
            }
        }
    }

    if let Ok(tagged) = lofty::read_from_path(audio_path) {
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(embedded) = tag.get_string(&ItemKey::Lyrics) {
                let trimmed = embedded.trim();
                if !trimmed.is_empty() && trimmed.len() <= MAX_SIDECAR_LYRIC_BYTES {
                    let parsed = parse_lrc(trimmed);
                    if !parsed.is_empty() {
                        return parsed;
                    }
                }
            }
        }
    }

    Vec::new()
}

pub fn compute_local_stat_digest(audio_path: &Path, sidecar_path: Option<&Path>) -> Option<String> {
    let meta = fs::metadata(audio_path).ok()?;
    let size = meta.len();
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let sidecar_ms = sidecar_path
        .and_then(|sp| fs::metadata(sp).ok())
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Some(format!("stat_v1:{size}:{mtime_ms}:{sidecar_ms}"))
}

/// Computes a fast deterministic fingerprint from file size + first 64 KiB
/// so renaming or re-scanning remains stable.
pub fn compute_audio_fingerprint(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    let mut buf = [0u8; 65536];
    let n = file.read(&mut buf).map_err(|e| e.to_string())?;

    let mut hasher = Sha256::new();
    hasher.update(meta.len().to_le_bytes());
    hasher.update(&buf[..n]);
    let digest = hex::encode(hasher.finalize());
    Ok(format!("loc_{}", &digest[..20]))
}

fn split_artists(raw: &str) -> Vec<ArtistDto> {
    let normalized = raw
        .replace(" / ", "/")
        .replace('、', "/")
        .replace("; ", "/")
        .replace(';', "/");
    let list: Vec<ArtistDto> = normalized
        .split('/')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|name| ArtistDto {
            id: String::new(),
            name: name.to_string(),
        })
        .collect();
    if list.is_empty() {
        vec![ArtistDto {
            id: String::new(),
            name: "未知艺人".into(),
        }]
    } else {
        list
    }
}

fn find_sibling_cover_cached(
    path: &Path,
    dir_cache: &mut HashMap<PathBuf, String>,
) -> String {
    let Some(parent) = path.parent() else {
        return String::new();
    };
    if let Some(cached) = dir_cache.get(parent) {
        return cached.clone();
    }
    let mut resolved = String::new();
    for name in ["cover.jpg", "cover.jpeg", "cover.png", "folder.jpg", "folder.png"] {
        let candidate = parent.join(name);
        if let Ok(meta) = fs::metadata(&candidate) {
            if meta.is_file() && meta.len() > 0 && (meta.len() as usize) <= MAX_COVER_BYTES {
                if let Ok(bytes) = fs::read(&candidate) {
                    let mime = if name.ends_with(".png") {
                        "image/png"
                    } else {
                        "image/jpeg"
                    };
                    resolved = format!("data:{mime};base64,{}", STANDARD.encode(bytes));
                    break;
                }
            }
        }
    }
    if dir_cache.len() >= MAX_DIR_COVER_CACHE_ENTRIES {
        dir_cache.clear();
    }
    dir_cache.insert(parent.to_path_buf(), resolved.clone());
    resolved
}

fn parse_filename_fallback(path: &Path) -> Result<(String, String), String> {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "invalid filename".to_string())?;
    if let Some((a, t)) = stem.split_once(" - ") {
        Ok((a.trim().to_string(), t.trim().to_string()))
    } else {
        Ok(("本地音频库".to_string(), stem.trim().to_string()))
    }
}

fn parse_local_audio_file_with_dir_cache(
    path: &Path,
    dir_cover_cache: &mut HashMap<PathBuf, String>,
) -> Result<SourceTrackInput, String> {
    if !is_supported_audio_file(path) {
        return Err("unsupported audio extension".into());
    }
    let source_path_id = path.to_string_lossy().to_string();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("flac")
        .to_ascii_lowercase();

    let default_quality = match ext.as_str() {
        "wav" | "aiff" | "aif" => "hires",
        "flac" | "ape" | "wv" => "lossless",
        _ => "standard",
    };

    if let Ok(tagged_file) = lofty::read_from_path(path) {
        let props = tagged_file.properties();
        let dur_ms = props.duration().as_millis() as i64;
        let sample_rate = props.sample_rate().unwrap_or(0);
        let bit_depth = props.bit_depth().unwrap_or(0);

        let is_lossless_codec = matches!(
            ext.as_str(),
            "flac" | "wav" | "aiff" | "aif" | "ape" | "wv"
        ) || (ext == "m4a" && props.overall_bitrate().unwrap_or(0) > 500);

        let quality = if bit_depth >= 24 || sample_rate > 48_000 {
            "hires"
        } else if is_lossless_codec {
            "lossless"
        } else {
            default_quality
        };

        let (fallback_artist, fallback_title) = parse_filename_fallback(path)?;
        let tag_opt = tagged_file
            .primary_tag()
            .or_else(|| tagged_file.first_tag());

        let title = tag_opt
            .and_then(|t| t.title().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback_title);

        let artist_raw = tag_opt
            .and_then(|t| t.artist().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback_artist);

        let album = tag_opt
            .and_then(|t| t.album().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .map(|a| AlbumDto {
                id: String::new(),
                title: a,
            });

        let mut cover_url = String::new();
        if let Some(pic) = tag_opt.and_then(|t| t.pictures().first()) {
            let bytes = pic.data();
            if !bytes.is_empty() && bytes.len() <= MAX_COVER_BYTES {
                let mime = pic
                    .mime_type()
                    .map(|m| m.as_str())
                    .unwrap_or("image/jpeg");
                cover_url = format!("data:{mime};base64,{}", STANDARD.encode(bytes));
            }
        }
        if cover_url.is_empty() {
            cover_url = find_sibling_cover_cached(path, dir_cover_cache);
        }

        return Ok(SourceTrackInput {
            source: "local".into(),
            source_track_id: source_path_id,
            title,
            artists: split_artists(&artist_raw),
            album,
            duration_ms: if dur_ms > 0 { Some(dur_ms) } else { None },
            cover_url,
            access: "full".into(),
            quality: quality.into(),
        });
    }

    let (artist_name, title_name) = parse_filename_fallback(path)?;
    Ok(SourceTrackInput {
        source: "local".into(),
        source_track_id: source_path_id,
        title: title_name,
        artists: split_artists(&artist_name),
        album: Some(AlbumDto {
            id: String::new(),
            title: "本地无损曲库".into(),
        }),
        duration_ms: None,
        cover_url: find_sibling_cover_cached(path, dir_cover_cache),
        access: "full".into(),
        quality: default_quality.into(),
    })
}

/// Parses a single audio file's tags via `lofty`, preserving real duration/audio properties
/// and embedded/sibling cover art even when partial tags are missing.
pub fn parse_local_audio_file(path: &Path) -> Result<SourceTrackInput, String> {
    let mut cache = HashMap::new();
    parse_local_audio_file_with_dir_cache(path, &mut cache)
}

/// Fast incremental directory scanner with `.lrc`/`.hmrc`/`.ttml`/`.yrc` sidecar detection
/// and bounded directory cover caching. Unchanged files matching `known_cache` skip tag/cover I/O.
pub fn scan_local_directory_incremental<F>(
    dir: &Path,
    known_cache: &HashMap<String, CachedLocalEntry>,
    mut on_progress: F,
) -> Result<LocalScanSummary, String>
where
    F: FnMut(LocalScanProgress),
{
    if !dir.exists() {
        return Err(format!("目录不存在: {}", dir.display()));
    }
    if !dir.is_dir() {
        return Err(format!("路径不是目录: {}", dir.display()));
    }
    let mut scanned_files = 0usize;
    let mut skipped_files = 0usize;
    let mut sidecar_lyrics_found = 0usize;
    let mut cached_hits = 0usize;
    let mut imported_tracks = Vec::new();
    let mut stat_digests = HashMap::new();
    let mut tracks_with_sidecar_lrc = HashSet::new();
    let mut dir_cover_cache: HashMap<PathBuf, String> = HashMap::new();

    for entry in WalkDir::new(dir).follow_links(false).max_depth(8) {
        if imported_tracks.len() >= MAX_LOCAL_SCAN_TRACKS {
            break;
        }
        let Ok(entry) = entry else {
            skipped_files += 1;
            continue;
        };
        let p = entry.path();
        if p.is_file() && is_supported_audio_file(p) {
            scanned_files += 1;
            let path_key = p.to_string_lossy().to_string();
            let sidecar_opt = detect_sidecar_lyric_path(p);
            if sidecar_opt.is_some() {
                sidecar_lyrics_found += 1;
                tracks_with_sidecar_lrc.insert(path_key.clone());
            }

            let cur_digest = compute_local_stat_digest(p, sidecar_opt.as_deref());
            if let (Some(ref dig), Some(known)) = (&cur_digest, known_cache.get(&path_key)) {
                if &known.stat_digest == dig {
                    cached_hits += 1;
                    stat_digests.insert(path_key, dig.clone());
                    imported_tracks.push(known.track.clone());
                } else {
                    match parse_local_audio_file_with_dir_cache(p, &mut dir_cover_cache) {
                        Ok(track) => {
                            stat_digests.insert(path_key, dig.clone());
                            imported_tracks.push(track);
                        }
                        Err(_) => skipped_files += 1,
                    }
                }
            } else {
                match parse_local_audio_file_with_dir_cache(p, &mut dir_cover_cache) {
                    Ok(track) => {
                        if let Some(dig) = cur_digest {
                            stat_digests.insert(path_key, dig);
                        }
                        imported_tracks.push(track);
                    }
                    Err(_) => skipped_files += 1,
                }
            }

            if scanned_files % 10 == 0 || scanned_files <= 3 {
                on_progress(LocalScanProgress {
                    scanned_files,
                    imported_count: imported_tracks.len(),
                    current_file: p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_string(),
                });
            }
        }
    }

    Ok(LocalScanSummary {
        scanned_files,
        skipped_files,
        imported_tracks,
        sidecar_lyrics_found,
        cached_hits,
        stat_digests,
        tracks_with_sidecar_lrc,
    })
}

/// Recursively scans a directory for supported audio files with optional progress callback.
pub fn scan_local_directory_with_progress<F>(
    dir: &Path,
    on_progress: F,
) -> Result<LocalScanSummary, String>
where
    F: FnMut(LocalScanProgress),
{
    scan_local_directory_incremental(dir, &HashMap::new(), on_progress)
}

/// Recursively scans a directory for supported audio files.
pub fn scan_local_directory(dir: &Path) -> Result<LocalScanSummary, String> {
    scan_local_directory_incremental(dir, &HashMap::new(), |_| {})
}
