//! Where ChartDesk keeps things. Shared by the desktop app and the MCP server.
//!
//! - journal home (drawings, settings, journal exports): portable, can live inside a git repo so
//!   the journal follows you to another computer.
//!   CHARTDESK_HOME, else "home" in the config file, else ~/Documents/ChartDesk.
//! - market data (MT5 CSV exports): CHARTDESK_DATA, else "data" in the config file, else ~/Documents.
//! - cache (binary bars) and state (what is on screen now): machine-local, never in the journal home.
//!
//! Config file: $XDG_CONFIG_HOME/chartdesk/config.json (default ~/.config/chartdesk/config.json),
//! e.g. {"home": "~/Documents/backup-sync/chartdesk", "data": "~/Documents"}.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct Config {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub home: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}

pub fn user_home() -> PathBuf {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

/// Expands a leading "~/" (config files are written by hand and by agents).
pub fn expand(p: &str) -> PathBuf {
    if p == "~" {
        user_home()
    } else if let Some(rest) = p.strip_prefix("~/") {
        user_home().join(rest)
    } else {
        PathBuf::from(p)
    }
}

fn xdg(var: &str, fallback: &str) -> PathBuf {
    std::env::var_os(var).map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| user_home().join(fallback))
}

pub fn config_path() -> PathBuf {
    xdg("XDG_CONFIG_HOME", ".config").join("chartdesk").join("config.json")
}

pub fn load_config() -> Config {
    fs::read_to_string(config_path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn save_config(c: &Config) -> std::io::Result<()> {
    let p = config_path();
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir)?;
    }
    fs::write(p, serde_json::to_string_pretty(c).unwrap_or_default())
}

fn env_path(var: &str) -> Option<PathBuf> {
    std::env::var(var).ok().filter(|s| !s.trim().is_empty()).map(|s| expand(&s))
}

/// Journal home: drawings/, settings/, journal/.
pub fn store_dir() -> PathBuf {
    env_path("CHARTDESK_HOME")
        .or_else(|| load_config().home.map(|h| expand(&h)))
        .unwrap_or_else(|| user_home().join("Documents").join("ChartDesk"))
}

/// Folder with the MT5 CSV exports.
pub fn data_dir() -> PathBuf {
    env_path("CHARTDESK_DATA")
        .or_else(|| load_config().data.map(|h| expand(&h)))
        .unwrap_or_else(|| user_home().join("Documents"))
}

/// Machine-local cache of parsed bars.
pub fn cache_dir() -> PathBuf {
    env_path("CHARTDESK_CACHE").unwrap_or_else(|| xdg("XDG_CACHE_HOME", ".cache").join("chartdesk"))
}

/// Machine-local app state (view.json: what is on screen now).
pub fn state_dir() -> PathBuf {
    xdg("XDG_STATE_HOME", ".local/state").join("chartdesk")
}

/// Makes the journal home safe to keep in git: ignores anything machine-local that might land there.
pub fn prepare_home(home: &Path) {
    let _ = fs::create_dir_all(home);
    let gi = home.join(".gitignore");
    if !gi.exists() {
        let _ = fs::write(gi, "# machine-local files (ChartDesk)\ncache/\nstate/\n*.tmp\n*.lock\n");
    }
}

/// Moves an old cache (journal home/cache, before the cache became machine-local) to the cache dir.
pub fn migrate_cache(home: &Path) {
    let old = home.join("cache");
    let new = cache_dir();
    if old.is_dir() && !new.exists() {
        if let Some(parent) = new.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::rename(&old, &new).is_err() {
            let _ = fs::create_dir_all(&new);
        }
    }
}
