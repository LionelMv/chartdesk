pub mod data;
pub mod paths;
pub mod store;

use data::{BarsOut, Series, SymbolFiles};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::sync::{Arc, Mutex};

pub use paths::{cache_dir, data_dir, state_dir, store_dir};

#[derive(Default)]
pub struct AppState {
    symbols: Mutex<HashMap<String, Arc<Series>>>,
    frames: Mutex<HashMap<(String, String), Arc<Vec<data::Bar>>>>,
}

impl AppState {
    pub fn series(&self, name: &str) -> Result<Arc<Series>, String> {
        if let Some(s) = self.symbols.lock().unwrap().get(name) {
            return Ok(s.clone());
        }
        let files = data::scan(&data_dir())
            .into_iter()
            .find(|s| s.name == name)
            .ok_or_else(|| format!("symbol {name} not found in {}", data_dir().display()))?
            .files;
        let s = Arc::new(data::load_symbol(name, &files, &cache_dir())?);
        self.symbols.lock().unwrap().insert(name.to_string(), s.clone());
        Ok(s)
    }

    pub fn frame(&self, name: &str, tf: &str) -> Result<Arc<Vec<data::Bar>>, String> {
        self.frame_session(name, tf, &data::Session::Server)
    }

    pub fn frame_session(&self, name: &str, tf: &str, session: &data::Session) -> Result<Arc<Vec<data::Bar>>, String> {
        let key = (name.to_string(), format!("{tf}|{}", session.key()));
        if let Some(f) = self.frames.lock().unwrap().get(&key) {
            return Ok(f.clone());
        }
        let s = self.series(name)?;
        let secs = data::tf_seconds(tf).ok_or_else(|| format!("unknown timeframe {tf}"))?;
        let f = Arc::new(if secs <= s.base_sec {
            s.bars.clone()
        } else {
            data::resample_session(&s.bars, tf, session)
        });
        let mut frames = self.frames.lock().unwrap();
        // Only keep the frames of the symbol in use, so memory stays bounded.
        frames.retain(|(sym, _), _| sym == name);
        frames.insert(key, f.clone());
        Ok(f)
    }
}

#[derive(Serialize)]
struct SymbolMeta {
    name: String,
    digits: u32,
    base_sec: i64,
    count: usize,
    first: i64,
    last: i64,
    timeframes: Vec<&'static str>,
}

#[derive(Serialize)]
struct Paths {
    data: String,
    store: String,
}

#[tauri::command]
fn get_paths() -> Paths {
    Paths {
        data: data_dir().to_string_lossy().into(),
        store: store_dir().to_string_lossy().into(),
    }
}

#[tauri::command]
async fn list_symbols() -> Vec<SymbolFiles> {
    tauri::async_runtime::spawn_blocking(|| data::scan(&data_dir())).await.unwrap_or_default()
}

#[tauri::command]
async fn open_symbol(state: tauri::State<'_, Arc<AppState>>, symbol: String) -> Result<SymbolMeta, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let s = st.series(&symbol)?;
        let timeframes = data::TIMEFRAMES
            .iter()
            .copied()
            .filter(|tf| data::tf_seconds(tf).unwrap() >= s.base_sec)
            .collect();
        Ok(SymbolMeta {
            name: symbol,
            digits: s.digits,
            base_sec: s.base_sec,
            count: s.bars.len(),
            first: s.bars.first().map(|b| b.t).unwrap_or(0),
            last: s.bars.last().map(|b| b.t).unwrap_or(0),
            timeframes,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_bars(
    state: tauri::State<'_, Arc<AppState>>,
    symbol: String,
    tf: String,
    mode: String,
    t: Option<i64>,
    count: usize,
    session: Option<String>,
) -> Result<BarsOut, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let f = st.frame_session(&symbol, &tf, &data::Session::parse(session.as_deref()))?;
        Ok(data::window(&f, &mode, t, count.min(200_000)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct ReplayOut {
    /// Replay time: everything up to here is shown (server time).
    cut: i64,
    /// True when the cut is at the end of the data.
    end: bool,
    bars: BarsOut,
}

/// Bar replay: moves the cut (`action`: start | next | prev | none) and returns the `count` bars
/// of `tf` that exist at the new cut, the last one possibly still forming.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn replay_bars(
    state: tauri::State<'_, Arc<AppState>>,
    symbol: String,
    tf: String,
    session: Option<String>,
    cut: i64,
    action: String,
    step_tf: Option<String>,
    count: usize,
) -> Result<ReplayOut, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let sess = data::Session::parse(session.as_deref());
        let s = st.series(&symbol)?;
        let f = st.frame_session(&symbol, &tf, &sess)?;
        let step = match step_tf.as_deref() {
            Some(x) if x != tf => st.frame_session(&symbol, x, &sess)?,
            _ => f.clone(),
        };
        let cut = data::replay_move(&s.bars, s.base_sec, &f, &step, cut, &action);
        let end = s.bars.last().map(|b| cut >= b.t + s.base_sec).unwrap_or(true);
        Ok(ReplayOut { cut, end, bars: data::replay_window(&s.bars, s.base_sec, &f, cut, count.min(200_000)) })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Only plain file names are allowed, so the frontend can't write outside the store.
fn safe_name(name: &str) -> Result<String, String> {
    let ok = !name.is_empty()
        && name.len() < 128
        && !name.starts_with('.')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    if ok { Ok(name.to_string()) } else { Err(format!("bad name {name}")) }
}

#[tauri::command]
fn read_store(folder: String, name: String) -> Result<Option<String>, String> {
    let p = store_dir().join(safe_name(&folder)?).join(safe_name(&name)?);
    match fs::read_to_string(&p) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn write_store(folder: String, name: String, content: String) -> Result<(), String> {
    let dir = store_dir().join(safe_name(&folder)?);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join(safe_name(&name)?);
    store::locked(&p, || store::atomic_write(&p, &content))
}

/// Saves a drawings file, keeping changes made on disk since the app last saw it (`seen`): an
/// agent's proposal, a git pull. See store::save_drawings. Returns what was written.
#[tauri::command]
fn save_drawings(name: String, content: String, base: Option<String>, seen: Option<String>) -> Result<String, String> {
    let p = store_dir().join("drawings").join(safe_name(&name)?);
    store::save_drawings(&p, &content, base.as_deref(), seen.as_deref())
}

/// Plays drawn long/short positions through the symbol's M1 data.
#[tauri::command]
async fn trade_outcomes(
    state: tauri::State<'_, Arc<AppState>>,
    symbol: String,
    trades: Vec<data::TradeIn>,
) -> Result<Vec<data::TradeOut>, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let s = st.series(&symbol)?;
        Ok(trades.iter().take(5000).map(|t| data::trade_outcome(&s.bars, s.base_sec, t)).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Machine-local state for other tools (e.g. view.json for the MCP server: what is on screen).
#[tauri::command]
fn write_state(name: String, content: String) -> Result<(), String> {
    let dir = state_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    store::atomic_write(&dir.join(safe_name(&name)?), &content)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let home = store_dir();
    paths::migrate_cache(&home);
    paths::prepare_home(&home);
    tauri::Builder::default()
        .manage(Arc::new(AppState::default()))
        .invoke_handler(tauri::generate_handler![
            get_paths,
            list_symbols,
            open_symbol,
            get_bars,
            replay_bars,
            read_store,
            write_store,
            trade_outcomes,
            write_state,
            save_drawings
        ])
        .run(tauri::generate_context!())
        .expect("error while running ChartDesk");
}
