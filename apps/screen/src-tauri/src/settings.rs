// The app's settings: the hub's address and the device's name, in settings.json in the app's own
// data folder. No token: that is the key store's (store.rs).
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub hub: Option<String>,
    #[serde(default)]
    pub device_name: Option<String>,
}

const FILE: &str = "settings.json";

impl Settings {
    /// The saved settings, or the defaults when there are none or they can't be read.
    pub fn load(dir: &Path) -> Settings {
        fs::read_to_string(dir.join(FILE))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, dir: &Path) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|e| format!("settings: {e}"))?;
        let text = serde_json::to_string_pretty(self).map_err(|e| format!("settings: {e}"))?;
        let tmp = dir.join(format!("{FILE}.tmp"));
        fs::write(&tmp, text + "\n").map_err(|e| format!("settings: {e}"))?;
        fs::rename(&tmp, dir.join(FILE)).map_err(|e| format!("settings: {e}"))
    }
}
