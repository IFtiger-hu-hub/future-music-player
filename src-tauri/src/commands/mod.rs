pub mod huawei_cmds;
pub mod library_cmds;
pub mod netease_cmds;
pub mod webdav_cmds;
pub mod window_cmds;

use crate::{bridge_server, huawei};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;

pub struct AppRuntimeState {
    pub active_attempt: Mutex<Option<huawei::AuthAttempt>>,
    pub active_session: Mutex<Option<huawei::MusicSession>>,
}

impl Default for AppRuntimeState {
    fn default() -> Self {
        Self {
            active_attempt: Mutex::new(None),
            active_session: Mutex::new(bridge_server::load_persisted_session()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HuaweiAuthPreview {
    pub authorize_url: String,
    pub redirect_uri: String,
    pub client_id: String,
    pub pkce_method: String,
    pub music_endpoint: String,
    pub digest_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HuaweiAuthSuccessPayload {
    pub sns_user_id: String,
    pub account_key: String,
    pub expire_time: String,
}
