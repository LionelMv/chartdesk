//! ChartDesk MCP server (stdio, JSON-RPC 2.0).
//!
//! Lets an AI agent read the user's chart journal (drawings with exact broker prices, their day and
//! role, trades with M1-replayed results), read candles on the same session grid as the app, find
//! CRTs and swings, replay a trade, and propose drawings that appear in the app tagged "AI".
//!
//! Times in and out are the journal clock, UTC+3, as "YYYY-MM-DD HH:MM" (server times are given too).
//! Works without the desktop app running. Paths: see src-tauri/src/paths.rs.

#[path = "../../src-tauri/src/data.rs"]
#[allow(dead_code)]
mod data;
#[path = "../../src-tauri/src/paths.rs"]
#[allow(dead_code)]
mod paths;
#[path = "../../src-tauri/src/store.rs"]
#[allow(dead_code)]
mod store;
mod analysis;

use data::{Bar, Series, Session, TradeIn};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::Arc;

const J: i64 = 3 * 3600; // journal clock = UTC+3
const PROTOCOL: &str = "2025-06-18";

// ---- time ---------------------------------------------------------------------------------

struct Clock {
    zone: String,
}

impl Clock {
    fn utc(&self, server_t: i64) -> i64 {
        server_t - data::server_offset(server_t, &self.zone)
    }
    fn server(&self, utc: i64) -> i64 {
        let s = utc + data::server_offset(utc + 2 * 3600, &self.zone);
        utc + data::server_offset(s, &self.zone)
    }
    /// "YYYY-MM-DD HH:MM" on the journal clock.
    fn fmt(&self, server_t: i64) -> String {
        fmt_naive(self.utc(server_t) + J)
    }
    fn day(&self, server_t: i64) -> String {
        self.fmt(server_t)[..10].to_string()
    }
    /// Parses "YYYY-MM-DD" or "YYYY-MM-DD HH:MM" (journal clock) to server time.
    fn parse(&self, s: &str) -> Result<i64, String> {
        let naive = parse_naive(s).ok_or_else(|| format!("bad time \"{s}\": use YYYY-MM-DD or YYYY-MM-DD HH:MM (UTC+3)"))?;
        Ok(self.server(naive - J))
    }
}

fn fmt_naive(t: i64) -> String {
    let (y, m, d) = data::civil_from_days(t.div_euclid(86400));
    let s = t.rem_euclid(86400);
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}", s / 3600, s % 3600 / 60)
}

fn parse_naive(s: &str) -> Option<i64> {
    let s = s.trim().replace('T', " ");
    let (date, time) = s.split_once(' ').unwrap_or((s.as_str(), "00:00"));
    let mut d = date.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, dd) = (d.next()??, d.next()??, d.next()??);
    let mut t = time.split(':').map(|x| x.parse::<i64>().ok());
    let (hh, mm) = (t.next()??, t.next().flatten().unwrap_or(0));
    if !(1970..=2200).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&dd) || !(0..24).contains(&hh) || !(0..60).contains(&mm) {
        return None;
    }
    Some(data::days_from_civil(y, m, dd) * 86400 + hh * 3600 + mm * 60)
}

fn fmt_server(t: i64) -> String {
    fmt_naive(t)
}

// ---- the journal home -----------------------------------------------------------------------

fn settings() -> Value {
    fs::read_to_string(paths::store_dir().join("settings").join("settings.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(json!({}))
}

fn view() -> Option<Value> {
    fs::read_to_string(paths::state_dir().join("view.json")).ok().and_then(|s| serde_json::from_str(&s).ok())
}

fn clock() -> Clock {
    let s = settings();
    Clock { zone: s["chart"]["dataTz"].as_str().unwrap_or("EET").to_string() }
}

/// Same file naming as the app (src/main.ts drawingsFile).
fn drawings_path(symbol: &str) -> PathBuf {
    let mut s = String::new();
    for c in symbol.chars() {
        if c.is_ascii_alphanumeric() || "._-".contains(c) {
            s.push(c);
        } else {
            s.push_str(&format!("-x{:x}-", c as u32));
        }
    }
    if let Some(rest) = s.strip_prefix('.') {
        s = format!("-x2e-{rest}");
    }
    paths::store_dir().join("drawings").join(format!("{s}.json"))
}

fn read_drawings(symbol: &str) -> Result<(Value, Vec<Value>), String> {
    let p = drawings_path(symbol);
    let raw = match fs::read_to_string(&p) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((json!({ "symbol": symbol }), vec![])),
        Err(e) => return Err(format!("cannot read {}: {e}", p.display())),
    };
    let doc: Value = serde_json::from_str(&raw).map_err(|e| format!("{} is not valid JSON ({e}); not touching it", p.display()))?;
    let list = doc["drawings"].as_array().cloned().unwrap_or_default();
    Ok((doc, list))
}

/// Changes the drawings list under the shared lock (the app may be saving the same file).
fn update_drawings<T>(symbol: &str, f: impl FnOnce(&mut Vec<Value>) -> Result<T, String>) -> Result<T, String> {
    store::update_doc(&drawings_path(symbol), |doc| {
        let mut list = doc["drawings"].as_array().cloned().unwrap_or_default();
        let out = f(&mut list)?;
        doc["symbol"] = json!(symbol);
        doc["drawings"] = Value::Array(list);
        doc["updated"] = json!(now_iso());
        Ok(out)
    })
}

fn now_secs() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}
fn now_iso() -> String {
    let t = now_secs();
    format!("{}:{:02}Z", fmt_naive(t).replace(' ', "T"), t % 60)
}

fn new_id() -> String {
    let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("ai{:x}", n % 0xffff_ffff_ffff)
}

// ---- drawings as the agent sees them ------------------------------------------------------------

fn is_position(d: &Value) -> bool {
    matches!(d["type"].as_str(), Some("long") | Some("short"))
}

fn point(d: &Value, i: usize) -> Option<(i64, f64)> {
    let p = &d["points"][i];
    Some((p["time"].as_i64()?, p["price"].as_f64()?))
}

/// The trading day a drawing belongs to (explicit, else its first point's day).
fn drawing_day(d: &Value, c: &Clock) -> String {
    d["journal"]["day"].as_str().filter(|s| !s.is_empty()).map(String::from).unwrap_or_else(|| point(d, 0).map(|p| c.day(p.0)).unwrap_or_default())
}

fn round(x: f64, digits: u32) -> f64 {
    let f = 10f64.powi(digits as i32);
    (x * f).round() / f
}

/// Compact description with exact prices (journal-clock times).
fn describe(d: &Value, c: &Clock) -> Value {
    let mut o = Map::new();
    o.insert("id".into(), d["id"].clone());
    o.insert("tool".into(), d["type"].clone());
    o.insert("day".into(), json!(drawing_day(d, c)));
    if let Some(r) = d["journal"]["role"].as_str().filter(|s| !s.is_empty()) {
        o.insert("role".into(), json!(r));
    }
    for k in ["idea", "model", "note"] {
        if let Some(v) = d["journal"][k].as_str().filter(|s| !s.is_empty()) {
            o.insert(k.into(), json!(v));
        }
    }
    if let Some(t) = d["text"].as_str().filter(|s| !s.is_empty()) {
        o.insert("label".into(), json!(t));
    }
    if d["author"].as_str() == Some("ai") {
        o.insert("proposed_by_ai".into(), json!(true));
    }
    let pts: Vec<(i64, f64)> = (0..d["points"].as_array().map(|a| a.len()).unwrap_or(0)).filter_map(|i| point(d, i)).collect();
    let p5 = |x: f64| round(x, 5);
    match d["type"].as_str().unwrap_or("") {
        "hline" if !pts.is_empty() => {
            o.insert("price".into(), json!(p5(pts[0].1)));
        }
        "hray" | "text" if !pts.is_empty() => {
            o.insert("price".into(), json!(p5(pts[0].1)));
            o.insert("from".into(), json!(c.fmt(pts[0].0)));
        }
        "vline" if !pts.is_empty() => {
            o.insert("time".into(), json!(c.fmt(pts[0].0)));
        }
        "trendline" if pts.len() >= 2 => {
            o.insert("from".into(), json!({ "time": c.fmt(pts[0].0), "price": p5(pts[0].1) }));
            o.insert("to".into(), json!({ "time": c.fmt(pts[1].0), "price": p5(pts[1].1) }));
        }
        "rect" | "fib" if pts.len() >= 2 => {
            o.insert("top".into(), json!(p5(pts[0].1.max(pts[1].1))));
            o.insert("bottom".into(), json!(p5(pts[0].1.min(pts[1].1))));
            o.insert("from".into(), json!(c.fmt(pts[0].0.min(pts[1].0))));
            o.insert("to".into(), json!(c.fmt(pts[0].0.max(pts[1].0))));
            if d["type"] == "fib" {
                o.insert("level1".into(), json!(p5(pts[0].1)));
                o.insert("level0".into(), json!(p5(pts[1].1)));
            }
        }
        "long" | "short" if pts.len() >= 3 => {
            let (entry, target, stop) = (pts[0].1, pts[1].1, pts[2].1);
            let risk = (entry - stop).abs();
            o.insert("side".into(), json!(if d["type"] == "long" { "buy" } else { "sell" }));
            o.insert("entry".into(), json!(p5(entry)));
            o.insert("stop".into(), json!(p5(stop)));
            o.insert("target".into(), json!(p5(target)));
            o.insert("rr".into(), json!(if risk > 0.0 { round((target - entry).abs() / risk, 2) } else { 0.0 }));
            o.insert("from".into(), json!(c.fmt(pts[0].0)));
            o.insert("to".into(), json!(c.fmt(pts[1].0)));
        }
        _ => {}
    }
    Value::Object(o)
}

// ---- market data ------------------------------------------------------------------------------

#[derive(Default)]
struct Market {
    series: HashMap<String, Arc<Series>>,
    frames: HashMap<String, Arc<Vec<Bar>>>,
}

impl Market {
    fn symbols(&self) -> Vec<String> {
        data::scan(&paths::data_dir()).into_iter().map(|s| s.name).collect()
    }

    fn series(&mut self, symbol: &str) -> Result<Arc<Series>, String> {
        if let Some(s) = self.series.get(symbol) {
            return Ok(s.clone());
        }
        let files = data::scan(&paths::data_dir()).into_iter().find(|s| s.name == symbol).map(|s| s.files).ok_or_else(|| {
            format!(
                "no MT5 CSV export for {symbol} in {} — export bars from MT5 there (or set the data folder with the configure tool). Drawings and journal tools still work without it.",
                paths::data_dir().display()
            )
        })?;
        let s = Arc::new(data::load_symbol(symbol, &files, &paths::cache_dir())?);
        self.series.insert(symbol.to_string(), s.clone());
        Ok(s)
    }

    fn session(symbol: &str) -> Session {
        let s = settings();
        let mode = s["sessions"][symbol].as_str().map(String::from).unwrap_or_else(|| if symbol.to_uppercase().starts_with("XAU") { "ny18".into() } else { "server".into() });
        if mode == "ny18" {
            Session::NewYork18 { zone: s["chart"]["dataTz"].as_str().unwrap_or("EET").to_string() }
        } else {
            Session::Server
        }
    }

    fn frame(&mut self, symbol: &str, tf: &str) -> Result<(Arc<Vec<Bar>>, u32), String> {
        let secs = data::tf_seconds(tf).ok_or_else(|| format!("unknown timeframe {tf}; use one of {}", data::TIMEFRAMES.join(", ")))?;
        let s = self.series(symbol)?;
        let session = Self::session(symbol);
        let key = format!("{symbol}|{tf}|{}", session.key());
        if let Some(f) = self.frames.get(&key) {
            return Ok((f.clone(), s.digits));
        }
        let f = Arc::new(if secs <= s.base_sec { s.bars.clone() } else { data::resample_session(&s.bars, tf, &session) });
        self.frames.insert(key, f.clone());
        Ok((f, s.digits))
    }
}

fn idx(bars: &[Bar], t: i64) -> usize {
    bars.partition_point(|b| b.t < t)
}

fn candle(b: &Bar, c: &Clock, digits: u32) -> Value {
    json!({ "time": c.fmt(b.t), "server": fmt_server(b.t), "o": round(b.o, digits), "h": round(b.h, digits), "l": round(b.l, digits), "c": round(b.c, digits) })
}

// ---- tools ------------------------------------------------------------------------------------

fn tools() -> Value {
    let sym = json!({ "type": "string", "description": "Symbol, e.g. XAUUSDc. Default: the one on screen in the app, else the last used." });
    let day = json!({ "type": "string", "description": "Trading day YYYY-MM-DD (UTC+3)" });
    let time = |d: &str| json!({ "type": "string", "description": format!("{d} — YYYY-MM-DD HH:MM, UTC+3") });
    json!([
        { "name": "status", "description": "Start here. Paths (journal home, market data, config), symbols, data time zone, 4H session grid, what is on screen in the app right now, and setup problems with how to fix them.",
          "inputSchema": { "type": "object", "properties": {} } },
        { "name": "configure", "description": "Set where the journal home (drawings/settings/journal) and the MT5 CSV exports live on this computer; saved in the machine's ChartDesk config file. Use when status reports a wrong or missing path, e.g. home = <backup-sync clone>/chartdesk.",
          "inputSchema": { "type": "object", "properties": { "home": { "type": "string" }, "data": { "type": "string" } } } },
        { "name": "list_days", "description": "Days that have journal markings: counts by role, bias, number of trades.",
          "inputSchema": { "type": "object", "properties": { "symbol": sym } } },
        { "name": "get_day", "description": "Everything for one trading day: bias, levels by role (KL, targets, wrong-if, range) with exact broker prices, trades with their M1-replayed result, session times, Asia high/low (session open through the 08:45 15m candle: 01:00-09:00 UTC+3, 02:00-10:00 when US summer time is off), previous day high/low and the day's 4H candles (same grid as the app).",
          "inputSchema": { "type": "object", "properties": { "symbol": sym, "day": day }, "required": ["day"] } },
        { "name": "get_drawings", "description": "All drawings (optionally filtered by day range or role) with exact prices.",
          "inputSchema": { "type": "object", "properties": { "symbol": sym, "day": day, "from_day": day, "to_day": day,
            "role": { "type": "string", "enum": ["kl", "t1", "t2", "t3", "wrong", "range_hi", "range_lo", "bias_bull", "bias_bear"] } } } },
        { "name": "get_candles", "description": "OHLC candles from the broker's M1 data, on the same grid as the app (gold 4H starts 18:00 New York). Max 500.",
          "inputSchema": { "type": "object", "properties": { "symbol": sym, "timeframe": { "type": "string", "enum": ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1", "MN"] },
            "from": time("first candle"), "to": time("last candle (default: from + 500 candles)") }, "required": ["timeframe", "from"] } },
        { "name": "find_setups", "description": "CRTs (candle 2 swept candle 1's high/low: inside, engulf or outside; hammer / inverted hammer) and swing highs/lows (2 candles each side) with their status: intact, swept (wick through, closed back) or broken (body close), as of the latest data.",
          "inputSchema": { "type": "object", "properties": { "symbol": sym, "timeframe": { "type": "string", "enum": ["M5", "M15", "M30", "H1", "H4", "D1"] },
            "from": time("start"), "to": time("end (default: from + 1 day)") }, "required": ["timeframe", "from"] } },
        { "name": "replay_trade", "description": "Replays a trade on M1 data: fill when price trades at the entry (from the given time), then whichever of stop or target is hit first (a candle touching both counts as the stop). max_r = best excursion before the stop until the end, also after the target (as max_R in the bias research).",
          "inputSchema": { "type": "object", "properties": { "symbol": sym, "side": { "type": "string", "enum": ["buy", "sell"] },
            "entry": { "type": "number" }, "stop": { "type": "number" }, "target": { "type": "number" },
            "from": time("entry time"), "to": time("end of the trade (default: 23:59 that day)") }, "required": ["side", "entry", "stop", "target", "from"] } },
        { "name": "propose_drawing", "description": "Draw a level on the user's chart for them to review. It appears in ChartDesk tagged AI (the user accepts or deletes it) and in the journal exports. hline/hray: price (+from for hray). rect: top, bottom, from, to. trendline: from, to, price (or price_from/price_to). vline: from. text: price, from, label. long/short: entry, stop, target, from, to.",
          "inputSchema": { "type": "object", "properties": { "symbol": sym,
            "tool": { "type": "string", "enum": ["hline", "hray", "rect", "trendline", "vline", "text", "long", "short"] },
            "day": day, "role": { "type": "string", "enum": ["kl", "t1", "t2", "t3", "wrong", "range_hi", "range_lo", "bias_bull", "bias_bear"] },
            "label": { "type": "string" }, "price": { "type": "number" }, "price_from": { "type": "number" }, "price_to": { "type": "number" },
            "top": { "type": "number" }, "bottom": { "type": "number" }, "entry": { "type": "number" }, "stop": { "type": "number" }, "target": { "type": "number" },
            "from": time("start"), "to": time("end"), "idea": { "type": "string" }, "model": { "type": "string" }, "note": { "type": "string" } },
            "required": ["tool", "day"] } },
        { "name": "remove_proposal", "description": "Delete a drawing this agent proposed (only drawings still tagged AI; the user's own drawings are never touched).",
          "inputSchema": { "type": "object", "properties": { "symbol": sym, "id": { "type": "string" } }, "required": ["id"] } }
    ])
}

struct Server {
    market: Market,
}

fn arg_str<'a>(a: &'a Value, k: &str) -> Option<&'a str> {
    a[k].as_str().filter(|s| !s.trim().is_empty())
}
fn arg_num(a: &Value, k: &str) -> Option<f64> {
    a[k].as_f64()
}
fn need_num(a: &Value, k: &str) -> Result<f64, String> {
    arg_num(a, k).ok_or_else(|| format!("missing number \"{k}\""))
}

impl Server {
    fn symbol(&self, a: &Value) -> Result<String, String> {
        if let Some(s) = arg_str(a, "symbol") {
            return Ok(s.to_string());
        }
        if let Some(s) = view().and_then(|v| v["symbol"].as_str().map(String::from)) {
            return Ok(s);
        }
        if let Some(s) = settings()["symbol"].as_str() {
            return Ok(s.to_string());
        }
        self.market.symbols().into_iter().next().ok_or_else(|| "no symbol given and none found".into())
    }

    fn call(&mut self, name: &str, a: &Value) -> Result<Value, String> {
        match name {
            "status" => Ok(self.status()),
            "configure" => self.configure(a),
            "list_days" => self.list_days(a),
            "get_day" => self.get_day(a),
            "get_drawings" => self.get_drawings(a),
            "get_candles" => self.get_candles(a),
            "find_setups" => self.find_setups(a),
            "replay_trade" => self.replay_trade(a),
            "propose_drawing" => self.propose(a),
            "remove_proposal" => self.remove(a),
            _ => Err(format!("unknown tool {name}")),
        }
    }

    fn status(&self) -> Value {
        let home = paths::store_dir();
        let data_dir = paths::data_dir();
        let s = settings();
        let symbols = self.market.symbols();
        let mut problems = Vec::new();
        if !home.join("drawings").is_dir() {
            problems.push(format!("No journal at {} (no drawings/ folder). If the journal is in a cloned repo, call configure with home = <that folder>.", home.display()));
        }
        if symbols.is_empty() {
            problems.push(format!("No MT5 CSV exports in {}. Candles, setups and replays need them: export bars from MT5 (File > Export bars) into that folder, or call configure with data = <folder>. The journal itself works without them.", data_dir.display()));
        }
        let drawing_files: Vec<String> = fs::read_dir(home.join("drawings")).map(|r| r.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".json") && !n.contains(".broken-")).collect()).unwrap_or_default();
        json!({
            "journal_home": home, "market_data": data_dir, "config_file": paths::config_path(), "cache": paths::cache_dir(),
            "symbols_with_market_data": symbols, "drawing_files": drawing_files,
            "data_time_zone": s["chart"]["dataTz"].as_str().unwrap_or("EET"),
            "journal_clock": "UTC+3 (all times in and out)",
            "sessions_4h": s["sessions"].clone(),
            "gold_4h_grid": "XAU symbols: 4H candles start 18:00 New York (01:00/02:00 UTC+3 depending on US summer time) unless set to server midnight in the app",
            "on_screen_now": view(), "problems": problems,
            "bar_replay": "If on_screen_now.replay is set, the user is in bar replay and only sees candles up to replay.until_utc3: do not reveal later prices unless they ask",
        })
    }

    fn configure(&mut self, a: &Value) -> Result<Value, String> {
        let mut c = paths::load_config();
        for (k, slot) in [("home", &mut c.home), ("data", &mut c.data)] {
            if let Some(v) = arg_str(a, k) {
                let p = paths::expand(v);
                if !p.is_dir() {
                    return Err(format!("{k}: {} is not a folder", p.display()));
                }
                *slot = Some(v.to_string());
            }
        }
        paths::save_config(&c).map_err(|e| e.to_string())?;
        if let Some(h) = &c.home {
            paths::prepare_home(&paths::expand(h));
        }
        self.market = Market::default();
        let mut st = self.status();
        st["saved_config"] = json!(c);
        st["note"] = json!("The desktop app reads the same config file at its next start. CHARTDESK_HOME / CHARTDESK_DATA environment variables override it.");
        Ok(st)
    }

    fn list_days(&self, a: &Value) -> Result<Value, String> {
        let symbol = self.symbol(a)?;
        let c = clock();
        let (_, list) = read_drawings(&symbol)?;
        let mut days: std::collections::BTreeMap<String, Value> = Default::default();
        for d in &list {
            let day = drawing_day(d, &c);
            let e = days.entry(day).or_insert_with(|| json!({ "drawings": 0, "trades": 0, "roles": {}, "bias": null }));
            if is_position(d) {
                e["trades"] = json!(e["trades"].as_i64().unwrap_or(0) + 1);
            } else {
                e["drawings"] = json!(e["drawings"].as_i64().unwrap_or(0) + 1);
            }
            if let Some(r) = d["journal"]["role"].as_str().filter(|s| !s.is_empty()) {
                e["roles"][r] = json!(e["roles"][r].as_i64().unwrap_or(0) + 1);
                if r == "bias_bull" || r == "bias_bear" {
                    e["bias"] = json!(if r == "bias_bull" { "bullish" } else { "bearish" });
                }
            }
        }
        Ok(json!({ "symbol": symbol, "days": days }))
    }

    fn get_drawings(&self, a: &Value) -> Result<Value, String> {
        let symbol = self.symbol(a)?;
        let c = clock();
        let (_, list) = read_drawings(&symbol)?;
        let (from, to) = match arg_str(a, "day") {
            Some(d) => (Some(d.to_string()), Some(d.to_string())),
            None => (arg_str(a, "from_day").map(String::from), arg_str(a, "to_day").map(String::from)),
        };
        let role = arg_str(a, "role");
        let out: Vec<Value> = list
            .iter()
            .filter(|d| {
                let day = drawing_day(d, &c);
                from.as_ref().is_none_or(|f| &day >= f) && to.as_ref().is_none_or(|t| &day <= t) && role.is_none_or(|r| d["journal"]["role"].as_str() == Some(r))
            })
            .map(|d| describe(d, &c))
            .collect();
        Ok(json!({ "symbol": symbol, "count": out.len(), "drawings": out }))
    }

    fn replay(&mut self, symbol: &str, d: &Value) -> Option<Value> {
        let s = self.market.series(symbol).ok()?;
        let (t0, entry) = point(d, 0)?;
        let (t1, target) = point(d, 1)?;
        let (_, stop) = point(d, 2)?;
        let tr = TradeIn { id: d["id"].as_str().unwrap_or("").into(), long: d["type"] == "long", t0, t1, entry, stop, target };
        Some(outcome_json(&data::trade_outcome(&s.bars, s.base_sec, &tr), &clock()))
    }

    fn get_day(&mut self, a: &Value) -> Result<Value, String> {
        let symbol = self.symbol(a)?;
        let day = arg_str(a, "day").ok_or("missing \"day\"")?.to_string();
        let c = clock();
        let start = c.parse(&day)?; // 00:00 UTC+3
        let (_, list) = read_drawings(&symbol)?;
        let mine: Vec<&Value> = list.iter().filter(|d| drawing_day(d, &c) == day).collect();
        let bias = mine.iter().find_map(|d| match d["journal"]["role"].as_str() {
            Some("bias_bull") => Some("bullish"),
            Some("bias_bear") => Some("bearish"),
            _ => None,
        });
        let mut levels: Map<String, Value> = Map::new();
        let mut other = Vec::new();
        for d in mine.iter().filter(|d| !is_position(d)) {
            match d["journal"]["role"].as_str().filter(|s| !s.is_empty()) {
                Some(r) => levels.entry(r.to_string()).or_insert_with(|| json!([])).as_array_mut().unwrap().push(describe(d, &c)),
                None => other.push(describe(d, &c)),
            }
        }
        let mut trades = Vec::new();
        for d in mine.iter().filter(|d| is_position(d)) {
            let mut t = describe(d, &c);
            if let Some(b) = bias {
                let buy = d["type"] == "long";
                t["vs_bias"] = json!(if (b == "bullish") == buy { "with" } else { "against" });
            }
            t["replay"] = self.replay(&symbol, d).unwrap_or(json!("no M1 data for this symbol on this computer"));
            trades.push(t);
        }
        // sessions on the journal clock
        let noon_utc = start - data::server_offset(start, &c.zone) + 9 * 3600;
        let dst = data::us_dst(noon_utc);
        let at = |h: i64| start + h * 3600;
        let late = if dst { 0 } else { 1 }; // an hour later when New York is on winter time
        let (w0, w1) = (7 + late, 14 + late);
        let mut out = json!({
            "symbol": symbol, "day": day, "bias": bias, "levels": levels, "other_drawings": other, "trades": trades,
            "sessions": { "us_summer_time": dst, "asia": format!("{:02}:00-{:02}:00", 1 + late, 9 + late), "window": format!("{w0:02}:00-{w1:02}:00") },
        });
        match self.market.frame(&symbol, "M1") {
            Ok((m1, digits)) => {
                let range = |t0: i64, t1: i64| {
                    let s = &m1[idx(&m1, t0)..idx(&m1, t1)];
                    if s.is_empty() {
                        return Value::Null;
                    }
                    let hi = s.iter().max_by(|x, y| x.h.total_cmp(&y.h)).unwrap();
                    let lo = s.iter().min_by(|x, y| x.l.total_cmp(&y.l)).unwrap();
                    json!({ "high": round(hi.h, digits), "high_at": c.fmt(hi.t), "low": round(lo.l, digits), "low_at": c.fmt(lo.t) })
                };
                out["asia_range"] = range(at(1 + late), at(9 + late));
                // previous trading day (Friday for a Monday)
                let prev = idx(&m1, at(0)).checked_sub(1).map(|k| c.parse(&c.day(m1[k].t)));
                if let Some(Ok(p0)) = prev {
                    out["previous_day"] = range(p0, p0 + 86400);
                    out["previous_day"]["day"] = json!(c.day(p0));
                }
                out["day_range"] = range(at(0), at(24));
                if let Ok((h4, d4)) = self.market.frame(&symbol, "H4") {
                    let s = &h4[idx(&h4, at(0))..idx(&h4, at(24))];
                    out["candles_4h"] = json!(s.iter().map(|b| candle(b, &c, d4)).collect::<Vec<_>>());
                }
            }
            Err(e) => out["market_data"] = json!(e),
        }
        Ok(out)
    }

    fn get_candles(&mut self, a: &Value) -> Result<Value, String> {
        let symbol = self.symbol(a)?;
        let tf = arg_str(a, "timeframe").ok_or("missing \"timeframe\"")?;
        let c = clock();
        let from = c.parse(arg_str(a, "from").ok_or("missing \"from\"")?)?;
        let (bars, digits) = self.market.frame(&symbol, tf)?;
        let i0 = idx(&bars, from);
        let i1 = match arg_str(a, "to") {
            Some(t) => idx(&bars, c.parse(t)? + 1),
            None => i0 + 500,
        }
        .min(bars.len())
        .min(i0 + 500);
        let rows: Vec<Value> = bars[i0..i1.max(i0)].iter().map(|b| candle(b, &c, digits)).collect();
        Ok(json!({ "symbol": symbol, "timeframe": tf, "session": Market::session(&symbol).key(), "count": rows.len(), "truncated": i1 - i0 >= 500, "candles": rows }))
    }

    fn find_setups(&mut self, a: &Value) -> Result<Value, String> {
        let symbol = self.symbol(a)?;
        let tf = arg_str(a, "timeframe").ok_or("missing \"timeframe\"")?;
        let c = clock();
        let from = c.parse(arg_str(a, "from").ok_or("missing \"from\"")?)?;
        let to = match arg_str(a, "to") {
            Some(t) => c.parse(t)?,
            None => from + 86400,
        };
        let (bars, digits) = self.market.frame(&symbol, tf)?;
        let (i0, i1) = (idx(&bars, from), idx(&bars, to + 1));
        let crts: Vec<Value> = (i0.max(1)..i1)
            .filter_map(|i| analysis::crt_at(&bars, i))
            .map(|k| {
                let (c1, c2) = (&bars[k.i - 1], &bars[k.i]);
                json!({ "c2_time": c.fmt(c2.t), "direction": if k.dir > 0 { "bullish" } else { "bearish" }, "type": k.kind, "hammer": k.hammer,
                        "swept": if k.dir > 0 { round(c1.l, digits) } else { round(c1.h, digits) },
                        "c1": candle(c1, &c, digits), "c2": candle(c2, &c, digits) })
            })
            .collect();
        let sw: Vec<Value> = analysis::swings(&bars)
            .into_iter()
            .filter(|s| s.i >= i0 && s.i < i1)
            .map(|s| {
                let status = if s.broken.is_some() { "broken" } else if s.swept.is_some() { "swept" } else { "intact" };
                json!({ "kind": if s.high { "high" } else { "low" }, "price": round(s.price, digits), "time": c.fmt(bars[s.i].t), "status": status,
                        "swept_at": s.swept.map(|k| c.fmt(bars[k].t)), "broken_at": s.broken.map(|k| c.fmt(bars[k].t)) })
            })
            .collect();
        Ok(json!({ "symbol": symbol, "timeframe": tf, "session": Market::session(&symbol).key(), "crts": crts, "swings": sw,
                   "rules": "CRT: C2 sweeps C1's high (bearish) or low (bullish) and closes back inside C1 (inside) or beyond its other side (engulf); outside = both sides, direction = C2 colour. Swing: 2 candles each side; swept = wick through and close back; broken = close through." }))
    }

    fn replay_trade(&mut self, a: &Value) -> Result<Value, String> {
        let symbol = self.symbol(a)?;
        let c = clock();
        let long = match arg_str(a, "side") {
            Some("buy") => true,
            Some("sell") => false,
            _ => return Err("side must be buy or sell".into()),
        };
        let (entry, stop, target) = (need_num(a, "entry")?, need_num(a, "stop")?, need_num(a, "target")?);
        if long != (target > entry) || long != (stop < entry) {
            return Err("for a buy: stop < entry < target; for a sell: target < entry < stop".into());
        }
        let t0 = c.parse(arg_str(a, "from").ok_or("missing \"from\"")?)?;
        let t1 = match arg_str(a, "to") {
            Some(t) => c.parse(t)?,
            None => c.parse(&c.day(t0))? + 86400 - 60, // end of that trading day (UTC+3)
        };
        let s = self.market.series(&symbol)?;
        let o = data::trade_outcome(&s.bars, s.base_sec, &TradeIn { id: "replay".into(), long, t0, t1, entry, stop, target });
        Ok(json!({ "symbol": symbol, "result": outcome_json(&o, &c) }))
    }

    fn propose(&mut self, a: &Value) -> Result<Value, String> {
        let symbol = self.symbol(a)?;
        let c = clock();
        let tool = arg_str(a, "tool").ok_or("missing \"tool\"")?;
        let day = arg_str(a, "day").ok_or("missing \"day\"")?;
        parse_naive(day).ok_or("day must be YYYY-MM-DD")?;
        let t = |k: &str| -> Result<i64, String> { c.parse(arg_str(a, k).ok_or_else(|| format!("missing \"{k}\" (YYYY-MM-DD HH:MM, UTC+3)"))?) };
        let pt = |time: i64, price: f64| json!({ "time": time, "price": price });
        let day_start = c.parse(day)?;
        let points = match tool {
            "hline" => vec![pt(day_start, need_num(a, "price")?)],
            "hray" | "text" => vec![pt(t("from")?, need_num(a, "price")?)],
            "vline" => vec![pt(t("from")?, 0.0)],
            "rect" => {
                let (top, bottom) = (need_num(a, "top")?, need_num(a, "bottom")?);
                vec![pt(t("from")?, top.max(bottom)), pt(t("to")?, top.min(bottom))]
            }
            "trendline" => {
                let (p0, p1) = match (arg_num(a, "price_from"), arg_num(a, "price_to"), arg_num(a, "price")) {
                    (Some(x), Some(y), _) => (x, y),
                    (_, _, Some(p)) => (p, p),
                    _ => return Err("trendline needs price (flat) or price_from and price_to".into()),
                };
                vec![pt(t("from")?, p0), pt(t("to")?, p1)]
            }
            "long" | "short" => {
                let (entry, stop, target) = (need_num(a, "entry")?, need_num(a, "stop")?, need_num(a, "target")?);
                let long = tool == "long";
                if long != (target > entry) || long != (stop < entry) {
                    return Err("long: stop < entry < target; short: target < entry < stop".into());
                }
                let (t0, t1) = (t("from")?, t("to")?);
                vec![pt(t0, entry), pt(t1, target), pt(t1, stop)]
            }
            _ => return Err(format!("unknown tool {tool}")),
        };
        let mut journal = json!({ "day": day });
        for k in ["role", "idea", "model", "note"] {
            if let Some(v) = arg_str(a, k) {
                journal[k] = json!(v);
            }
        }
        let id = new_id();
        let d = json!({
            "id": id, "type": tool, "points": points,
            "style": { "color": "#ff9800", "textColor": "#ff9800" },
            "visible": data::TIMEFRAMES, "text": arg_str(a, "label").unwrap_or(if tool == "text" { "AI" } else { "" }),
            "locked": false, "created": now_secs() * 1000, "journal": journal, "author": "ai",
        });
        let desc = describe(&d, &c);
        update_drawings(&symbol, |list| {
            list.push(d);
            Ok(())
        })?;
        Ok(json!({ "added": desc, "note": "Shown in ChartDesk within ~2 s, tagged AI, orange. The user accepts or deletes it; remove_proposal deletes it while it is still a proposal." }))
    }

    fn remove(&mut self, a: &Value) -> Result<Value, String> {
        let symbol = self.symbol(a)?;
        let id = arg_str(a, "id").ok_or("missing \"id\"")?;
        update_drawings(&symbol, |list| {
            let target = list.iter().find(|d| d["id"].as_str() == Some(id)).ok_or_else(|| format!("no drawing {id}"))?;
            if target["author"].as_str() != Some("ai") {
                return Err("that drawing belongs to the user (accepted or drawn by them); not removing it".into());
            }
            list.retain(|d| d["id"].as_str() != Some(id));
            Ok(())
        })?;
        Ok(json!({ "removed": id }))
    }
}

fn outcome_json(o: &data::TradeOut, c: &Clock) -> Value {
    json!({
        "result": o.result, "r": o.r.map(|x| round(x, 2)), "max_r": o.max_r.map(|x| round(x, 2)),
        "filled_at": o.fill_t.map(|t| c.fmt(t)), "exit_at": o.exit_t.map(|t| c.fmt(t)),
        "meaning": match o.result { "tp" => "target hit first", "sl" => "stop hit first", "open" => "neither hit by the end (r = marked at the last close)", _ => "entry price never traded" },
    })
}

// ---- JSON-RPC over stdio ------------------------------------------------------------------------

const INSTRUCTIONS: &str = "ChartDesk holds the user's XAUUSD chart journal: drawings with exact broker prices, each with a trading day and a role (kl = key level, t1-t3 = targets, wrong = wrong-if, range_hi/lo, bias_bull/bias_bear), and long/short trades replayed on M1 data. Call status first (it reports setup problems and what is on screen). For a day's analysis use get_day; check levels against price with get_candles / find_setups; use propose_drawing to show the user a level instead of describing it in words. All times are UTC+3 (journal clock). Gold 4H candles start 18:00 New York, like the user's charts.";

/// Command line: `--status`, or `--setup [--home DIR] [--data DIR]` (writes the config file).
/// Without arguments it serves MCP on stdin/stdout.
fn cli(args: &[String]) -> Option<i32> {
    let first = args.first()?.as_str();
    let mut server = Server { market: Market::default() };
    let print = |v: Value| println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
    match first {
        "--status" => print(server.status()),
        "--setup" => {
            let mut a = json!({});
            let mut it = args[1..].iter();
            while let Some(k) = it.next() {
                match (k.as_str(), it.next()) {
                    ("--home", Some(v)) => a["home"] = json!(v),
                    ("--data", Some(v)) => a["data"] = json!(v),
                    _ => {
                        eprintln!("usage: chartdesk-mcp --setup [--home DIR] [--data DIR]");
                        return Some(2);
                    }
                }
            }
            match server.configure(&a) {
                Ok(v) => print(v),
                Err(e) => {
                    eprintln!("{e}");
                    return Some(1);
                }
            }
        }
        "--help" | "-h" => println!("chartdesk-mcp: MCP server for ChartDesk (stdio).\n  --status                         show paths and setup problems\n  --setup [--home DIR] [--data DIR] set the journal home / MT5 CSV folder for this computer"),
        _ => {
            eprintln!("unknown option {first}; try --help");
            return Some(2);
        }
    }
    Some(0)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(code) = cli(&args) {
        std::process::exit(code);
    }
    let mut server = Server { market: Market::default() };
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let msg: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                let _ = writeln!(out, "{}", json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": e.to_string() } }));
                let _ = out.flush();
                continue;
            }
        };
        let Some(id) = msg.get("id").cloned() else { continue }; // notification
        let params = msg.get("params").cloned().unwrap_or(json!({}));
        let reply = match msg["method"].as_str().unwrap_or("") {
            "initialize" => Ok(json!({
                "protocolVersion": params["protocolVersion"].as_str().unwrap_or(PROTOCOL),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "chartdesk", "version": env!("CARGO_PKG_VERSION") },
                "instructions": INSTRUCTIONS,
            })),
            "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({ "tools": tools() })),
            "tools/call" => {
                let name = params["name"].as_str().unwrap_or("");
                let args = params.get("arguments").cloned().unwrap_or(json!({}));
                Ok(match server.call(name, &args) {
                    Ok(v) => json!({ "content": [{ "type": "text", "text": serde_json::to_string_pretty(&v).unwrap_or_default() }] }),
                    Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
                })
            }
            m => Err(json!({ "code": -32601, "message": format!("method not found: {m}") })),
        };
        let resp = match reply {
            Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
            Err(e) => json!({ "jsonrpc": "2.0", "id": id, "error": e }),
        };
        let _ = writeln!(out, "{resp}");
        let _ = out.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn journal_clock_round_trip() {
        let c = Clock { zone: "EET".into() };
        // 2026-12-01 02:00 UTC+3 = 23:00 UTC (Nov 30) = 01:00 server (EET winter)
        let t = c.parse("2026-12-01 02:00").unwrap();
        assert_eq!(fmt_server(t), "2026-12-01 01:00");
        assert_eq!(c.fmt(t), "2026-12-01 02:00");
        // summer: 01:00 UTC+3 = 22:00 UTC = 01:00 server (EEST)
        assert_eq!(fmt_server(c.parse("2026-07-07 01:00").unwrap()), "2026-07-07 01:00");
        assert!(c.parse("2026-13-01").is_err());
    }

    #[test]
    fn file_names_match_the_app() {
        std::env::set_var("CHARTDESK_HOME", "/tmp/x");
        assert!(drawings_path("XAUUSDc").ends_with("drawings/XAUUSDc.json"));
        assert!(drawings_path("EURUSD+").ends_with("drawings/EURUSD-x2b-.json"));
        assert!(drawings_path("US30 Cash").ends_with("drawings/US30-x20-Cash.json"));
    }
}
