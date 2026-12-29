use crate::bridge::{metadata_cache, stream_resolve_cache};
use crate::huawei::{MusicSession, VAULT_AAD};
use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use rand::RngCore;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

const MAX_ALLOWED_LOCAL_ROOTS: usize = 64;

#[derive(Clone)]
struct CacheSlot<T> {
    loaded: bool,
    value: Option<T>,
}

impl<T> Default for CacheSlot<T> {
    fn default() -> Self {
        Self {
            loaded: false,
            value: None,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct NeteaseSession {
    pub uid: String,
    pub nickname: String,
    pub avatar_url: String,
    #[serde(default)]
    pub cookie: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct WebdavSession {
    pub endpoint: String,
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub track_count: usize,
}

static VAULT_KEY: OnceLock<[u8; 32]> = OnceLock::new();
static HUAWEI_SESSION_CACHE: OnceLock<RwLock<CacheSlot<MusicSession>>> = OnceLock::new();
static NETEASE_SESSION_CACHE: OnceLock<RwLock<CacheSlot<NeteaseSession>>> = OnceLock::new();
static WEBDAV_SESSION_CACHE: OnceLock<RwLock<CacheSlot<WebdavSession>>> = OnceLock::new();
static LOCAL_ALLOWED_ROOTS: OnceLock<RwLock<Vec<PathBuf>>> = OnceLock::new();

pub(crate) fn home_dir() -> PathBuf {
    crate::db::LibraryDb::user_home_dir()
}

pub(crate) fn app_config_dir() -> PathBuf {
    crate::db::LibraryDb::app_config_dir()
}

/// Expands empty path or `~/...` path to `<home>/Music` or `<home>/...`.
pub fn expand_local_scan_dir(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "~" {
        return home_dir().join("Music");
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return home_dir().join(rest);
    }
    PathBuf::from(trimmed)
}

pub(crate) fn write_private_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    #[cfg(unix)]
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
        #[cfg(unix)]
        {
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    #[cfg(unix)]
    {
        let mut f = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        f.write_all(bytes)?;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        Ok(())
    }
    #[cfg(not(unix))]
    {
        fs::write(path, bytes)
    }
}

fn vault_key() -> &'static [u8; 32] {
    VAULT_KEY.get_or_init(|| {
        let key_path = app_config_dir().join(".vault.key");
        if let Ok(raw) = fs::read(&key_path) {
            if raw.len() == 32 {
                let mut arr = [0u8; 32];
                arr.copy_from_slice(&raw);
                return arr;
            }
        }
        let mut key = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut key);
        let _ = write_private_file(&key_path, &key);
        key
    })
}

pub(crate) fn seal_json_bytes(plaintext: &[u8]) -> Option<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(vault_key()).ok()?;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad: VAULT_AAD,
            },
        )
        .ok()?;
    let mut out = Vec::with_capacity(4 + 12 + ciphertext.len());
    out.extend_from_slice(b"FMS1");
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Some(out)
}

pub(crate) fn open_json_bytes(raw: &[u8]) -> Option<Vec<u8>> {
    if raw.len() > 256 * 1024 {
        return None;
    }
    if raw.starts_with(b"FMS1") {
        if raw.len() < 16 {
            return None;
        }
        let cipher = Aes256Gcm::new_from_slice(vault_key()).ok()?;
        let nonce = Nonce::from_slice(&raw[4..16]);
        cipher
            .decrypt(
                nonce,
                Payload {
                    msg: &raw[16..],
                    aad: VAULT_AAD,
                },
            )
            .ok()
    } else {
        // Legacy plaintext fallback (e.g., session written by Vite dev plugin)
        Some(raw.to_vec())
    }
}

fn local_roots_file() -> PathBuf {
    app_config_dir().join("local-roots.json")
}

fn init_local_roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::with_capacity(8);
    let default_music = home_dir().join("Music");
    if let Ok(canon) = fs::canonicalize(&default_music) {
        roots.push(canon);
    }
    if let Ok(raw) = fs::read_to_string(local_roots_file()) {
        if let Ok(arr) = serde_json::from_str::<Vec<String>>(&raw) {
            for s in arr.into_iter().take(MAX_ALLOWED_LOCAL_ROOTS) {
                if let Ok(canon) = fs::canonicalize(Path::new(&s)) {
                    if canon.is_dir() && !roots.contains(&canon) && roots.len() < MAX_ALLOWED_LOCAL_ROOTS {
                        roots.push(canon);
                    }
                }
            }
        }
    }
    roots
}

pub fn register_local_allowed_root(path: &Path) {
    let Ok(canon) = fs::canonicalize(path) else {
        return;
    };
    if !canon.is_dir() {
        return;
    }
    let lock = LOCAL_ALLOWED_ROOTS.get_or_init(|| RwLock::new(init_local_roots()));
    if let Ok(mut guard) = lock.write() {
        if !guard.contains(&canon) {
            if guard.len() >= MAX_ALLOWED_LOCAL_ROOTS {
                // Keep index 0 (default ~/Music) if present, evict oldest custom root
                let evict_idx = if guard.len() > 1 { 1 } else { 0 };
                guard.remove(evict_idx);
            }
            guard.push(canon);
            let serialized: Vec<String> =
                guard.iter().map(|p| p.to_string_lossy().to_string()).collect();
            if let Ok(json_bytes) = serde_json::to_vec_pretty(&serialized) {
                let _ = write_private_file(&local_roots_file(), &json_bytes);
            }
        }
    }
}

pub(crate) fn is_allowed_local_audio_path(raw_path: &str) -> Option<PathBuf> {
    let p = Path::new(raw_path);
    let canon = fs::canonicalize(p).ok()?;
    if !canon.is_file() || !crate::local_scanner::is_supported_audio_file(&canon) {
        return None;
    }
    let lock = LOCAL_ALLOWED_ROOTS.get_or_init(|| RwLock::new(init_local_roots()));
    let guard = lock.read().ok()?;
    if guard.iter().any(|root| canon.starts_with(root)) {
        Some(canon)
    } else {
        None
    }
}

fn future_session_file() -> PathBuf {
    app_config_dir().join("huawei-session.json")
}

pub fn is_huawei_session_expired(session: &MusicSession) -> bool {
    let exp = session.expire_time.trim();
    if exp.is_empty() {
        return false;
    }
    if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(exp, "%Y%m%d%H%M%S") {
        let exp_utc = dt.and_utc();
        return exp_utc <= chrono::Utc::now();
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(exp) {
        return dt.with_timezone(&chrono::Utc) <= chrono::Utc::now();
    }
    false
}

pub fn save_persisted_session(session: &MusicSession) {
    let path = future_session_file();
    let payload = json!({
        "token": session.token,
        "snsUserID": session.sns_user_id,
        "expireTime": session.expire_time,
    });
    if let Ok(raw) = serde_json::to_vec_pretty(&payload) {
        if let Some(sealed) = seal_json_bytes(&raw) {
            let _ = write_private_file(&path, &sealed);
        }
    }
    let cache = HUAWEI_SESSION_CACHE.get_or_init(|| RwLock::new(CacheSlot::default()));
    if let Ok(mut guard) = cache.write() {
        guard.loaded = true;
        guard.value = Some(session.clone());
    }
    stream_resolve_cache().remove_prefix("hw:");
    stream_resolve_cache().remove_prefix("ncm:");
}

pub fn clear_persisted_session() {
    let _ = fs::remove_file(future_session_file());
    let cache = HUAWEI_SESSION_CACHE.get_or_init(|| RwLock::new(CacheSlot::default()));
    if let Ok(mut guard) = cache.write() {
        guard.loaded = true;
        guard.value = None;
    }
    stream_resolve_cache().remove_prefix("hw:");
    stream_resolve_cache().remove_prefix("ncm:");
    metadata_cache().remove_prefix("hw:");
}

pub fn load_persisted_session() -> Option<MusicSession> {
    let cache = HUAWEI_SESSION_CACHE.get_or_init(|| RwLock::new(CacheSlot::default()));
    if let Ok(guard) = cache.read() {
        if guard.loaded {
            return guard.value.clone();
        }
    }

    let primary = future_session_file();
    let loaded = fs::read(&primary).ok().and_then(|bytes| {
        let plain = open_json_bytes(&bytes)?;
        let v: Value = serde_json::from_slice(&plain).ok()?;
        let token = v
            .get("token")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        let sns = v
            .get("snsUserID")
            .or_else(|| v.get("snsUserId"))
            .or_else(|| v.get("sns_user_id"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        let exp = v
            .get("expireTime")
            .or_else(|| v.get("expire_time"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        if !token.is_empty() && !sns.is_empty() {
            Some(MusicSession {
                token,
                sns_user_id: sns,
                expire_time: exp,
            })
        } else {
            None
        }
    });

    if let Ok(mut guard) = cache.write() {
        guard.loaded = true;
        guard.value = loaded.clone();
    }
    loaded
}

fn netease_session_file() -> PathBuf {
    app_config_dir().join("netease-session.json")
}

pub fn save_netease_session(session: &NeteaseSession) {
    let path = netease_session_file();
    if let Ok(raw) = serde_json::to_vec_pretty(session) {
        if let Some(sealed) = seal_json_bytes(&raw) {
            let _ = write_private_file(&path, &sealed);
        }
    }
    let cache = NETEASE_SESSION_CACHE.get_or_init(|| RwLock::new(CacheSlot::default()));
    if let Ok(mut guard) = cache.write() {
        guard.loaded = true;
        guard.value = Some(session.clone());
    }
    stream_resolve_cache().remove_prefix("ncm:");
    metadata_cache().remove_prefix("ncm:");
}

pub fn clear_netease_session() {
    let _ = fs::remove_file(netease_session_file());
    let cache = NETEASE_SESSION_CACHE.get_or_init(|| RwLock::new(CacheSlot::default()));
    if let Ok(mut guard) = cache.write() {
        guard.loaded = true;
        guard.value = None;
    }
    stream_resolve_cache().remove_prefix("ncm:");
    metadata_cache().remove_prefix("ncm:");
}

pub fn load_netease_session() -> Option<NeteaseSession> {
    let cache = NETEASE_SESSION_CACHE.get_or_init(|| RwLock::new(CacheSlot::default()));
    if let Ok(guard) = cache.read() {
        if guard.loaded {
            return guard.value.clone();
        }
    }
    let path = netease_session_file();
    let loaded = fs::read(&path).ok().and_then(|bytes| {
        let plain = open_json_bytes(&bytes)?;
        let sess: NeteaseSession = serde_json::from_slice(&plain).ok()?;
        if sess.uid.trim().is_empty() {
            None
        } else {
            Some(sess)
        }
    });
    if let Ok(mut guard) = cache.write() {
        guard.loaded = true;
        guard.value = loaded.clone();
    }
    loaded
}

fn webdav_session_file() -> PathBuf {
    app_config_dir().join("webdav-session.json")
}

pub fn load_webdav_session() -> Option<WebdavSession> {
    let cache = WEBDAV_SESSION_CACHE.get_or_init(|| RwLock::new(CacheSlot::default()));
    if let Ok(guard) = cache.read() {
        if guard.loaded {
            return guard.value.clone();
        }
    }
    let path = webdav_session_file();
    let loaded = fs::read(&path).ok().and_then(|bytes| {
        let plain = open_json_bytes(&bytes)?;
        let sess: WebdavSession = serde_json::from_slice(&plain).ok()?;
        if sess.endpoint.trim().is_empty() {
            None
        } else {
            Some(sess)
        }
    });
    if let Ok(mut guard) = cache.write() {
        guard.loaded = true;
        guard.value = loaded.clone();
    }
    loaded
}

pub fn save_webdav_session(sess: &WebdavSession) {
    let path = webdav_session_file();
    if let Ok(raw) = serde_json::to_vec_pretty(sess) {
        if let Some(sealed) = seal_json_bytes(&raw) {
            let _ = write_private_file(&path, &sealed);
        }
    }
    let cache = WEBDAV_SESSION_CACHE.get_or_init(|| RwLock::new(CacheSlot::default()));
    if let Ok(mut guard) = cache.write() {
        guard.loaded = true;
        guard.value = Some(sess.clone());
    }
    stream_resolve_cache().remove_prefix("dav:");
    stream_resolve_cache().remove_prefix("ncm:");
}

pub fn clear_webdav_session() {
    let _ = fs::remove_file(webdav_session_file());
    let cache = WEBDAV_SESSION_CACHE.get_or_init(|| RwLock::new(CacheSlot::default()));
    if let Ok(mut guard) = cache.write() {
        guard.loaded = true;
        guard.value = None;
    }
    stream_resolve_cache().remove_prefix("dav:");
    stream_resolve_cache().remove_prefix("ncm:");
}
