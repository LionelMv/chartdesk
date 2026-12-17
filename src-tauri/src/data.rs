//! Loading MT5 bar exports (CSV), caching them in a binary file, and
//! building higher timeframes from the base (usually M1) data.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bar {
    pub t: i64,
    pub o: f64,
    pub h: f64,
    pub l: f64,
    pub c: f64,
    pub v: f64,
}

pub struct Series {
    pub bars: Vec<Bar>,
    pub digits: u32,
    /// Resolution of the base data in seconds (60 for M1 exports).
    pub base_sec: i64,
}

#[derive(Serialize, Clone)]
pub struct SymbolFiles {
    pub name: String,
    pub files: Vec<String>,
}

/// Lists bar CSVs in `dir`, grouped by symbol (the file name up to the first '_').
/// Tick exports (BID/ASK columns) are skipped.
pub fn scan(dir: &Path) -> Vec<SymbolFiles> {
    let mut out: Vec<SymbolFiles> = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else { return out };
    let mut paths: Vec<PathBuf> = rd
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().map(|x| x.eq_ignore_ascii_case("csv")).unwrap_or(false))
        .collect();
    paths.sort();
    for p in paths {
        if !is_bar_file(&p) {
            continue;
        }
        let stem = p.file_stem().unwrap().to_string_lossy().to_string();
        let name = stem.split('_').next().unwrap_or(&stem).to_string();
        let file = p.to_string_lossy().to_string();
        match out.iter_mut().find(|s| s.name == name) {
            Some(s) => s.files.push(file),
            None => out.push(SymbolFiles { name, files: vec![file] }),
        }
    }
    out
}

fn is_bar_file(p: &Path) -> bool {
    let Ok(f) = fs::File::open(p) else { return false };
    let mut line = String::new();
    if BufReader::new(f).read_line(&mut line).is_err() {
        return false;
    }
    let up = line.to_ascii_uppercase();
    up.contains("OPEN") && up.contains("HIGH") && up.contains("LOW") && up.contains("CLOSE")
}

/// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's algorithm).
pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

pub fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn num(s: &str) -> Option<i64> {
    s.trim().parse().ok()
}

/// Parses "2018.01.02" (or 2018-01-02) + "00:00:00" (seconds optional) into unix seconds.
fn parse_time(date: &str, time: &str) -> Option<i64> {
    let mut dp = date.split(['.', '-', '/']);
    let (y, m, d) = (num(dp.next()?)?, num(dp.next()?)?, num(dp.next()?)?);
    let mut tp = time.split(':');
    let hh = num(tp.next()?)?;
    let mm = num(tp.next()?)?;
    let ss = tp.next().and_then(|s| s.split('.').next()).and_then(num).unwrap_or(0);
    // Reject nonsense values instead of overflowing on a corrupt line.
    if !(1900..=2200).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) || !(0..24).contains(&hh) || !(0..60).contains(&mm) || !(0..61).contains(&ss) {
        return None;
    }
    Some(days_from_civil(y, m, d) * 86400 + hh * 3600 + mm * 60 + ss)
}

fn decimals(s: &str) -> u32 {
    s.trim().split('.').nth(1).map(|f| f.len() as u32).unwrap_or(0)
}

/// Parses one MT5 "Export bars" file: DATE TIME OPEN HIGH LOW CLOSE TICKVOL [VOL SPREAD].
/// Also accepts comma separated files and a combined "date time" first column.
pub fn parse_file(path: &Path) -> Result<(Vec<Bar>, u32), String> {
    let text = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut lines = text.lines();
    let header = lines.next().unwrap_or("");
    let delim = if header.contains('\t') { '\t' } else { ',' };
    let mut bars = Vec::with_capacity(text.len() / 60);
    let mut digits = 0u32;
    let mut fields: Vec<&str> = Vec::with_capacity(9);
    for line in lines {
        fields.clear();
        fields.extend(line.split(delim));
        if fields.len() < 5 {
            continue;
        }
        // Either "date<TAB>time<TAB>o h l c ..." or "date time<TAB>o h l c ...".
        let (t, rest) = if fields[1].contains(':') {
            (parse_time(fields[0], fields[1]), &fields[2..])
        } else {
            let mut dt = fields[0].split_whitespace();
            match (dt.next(), dt.next()) {
                (Some(d), Some(tm)) => (parse_time(d, tm), &fields[1..]),
                _ => (None, &fields[1..]),
            }
        };
        let Some(t) = t else { continue };
        if rest.len() < 4 {
            continue;
        }
        let p = |i: usize| rest[i].trim().parse::<f64>().ok();
        let (Some(o), Some(h), Some(l), Some(c)) = (p(0), p(1), p(2), p(3)) else { continue };
        let v = rest.get(4).and_then(|s| s.trim().parse::<f64>().ok()).unwrap_or(0.0);
        if bars.len() < 2000 {
            digits = digits.max(decimals(rest[0])).max(decimals(rest[3]));
        }
        bars.push(Bar { t, o, h, l, c, v });
    }
    Ok((bars, digits))
}

/// Most common gap between bars = the base resolution of the data.
fn base_resolution(bars: &[Bar]) -> i64 {
    let mut counts: Vec<(i64, usize)> = Vec::new();
    for w in bars.windows(2).take(200_000) {
        let d = w[1].t - w[0].t;
        if d <= 0 {
            continue;
        }
        if let Some(e) = counts.iter_mut().find(|(g, _)| *g == d) {
            e.1 += 1;
        } else if counts.len() < 64 {
            counts.push((d, 1));
        }
    }
    counts.into_iter().max_by_key(|e| e.1).map(|e| e.0).unwrap_or(60)
}

/// MT5 exports can start with coarser (daily/hourly) history before the M1
/// data begins. Drop that prefix so every timeframe is built from one resolution.
fn trim_coarse_prefix(bars: &mut Vec<Bar>, base: i64) {
    const RUN: usize = 10;
    let start = bars
        .windows(RUN + 1)
        .position(|w| w.windows(2).all(|p| p[1].t - p[0].t == base));
    if let Some(s) = start {
        if s > 0 {
            bars.drain(..s);
        }
    }
}

pub fn merge(mut parts: Vec<Vec<Bar>>) -> Vec<Bar> {
    let mut all: Vec<Bar> = if parts.len() == 1 { parts.pop().unwrap() } else { parts.concat() };
    all.sort_by_key(|b| b.t);
    all.dedup_by_key(|b| b.t);
    all
}

fn cache_key(files: &[String]) -> String {
    let mut key = String::from("v1\n");
    for f in files {
        let meta = fs::metadata(f).ok();
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime = meta
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        key.push_str(&format!("{f}|{size}|{mtime}\n"));
    }
    key
}

fn write_cache(path: &Path, s: &Series) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(16 + s.bars.len() * 48);
    buf.extend_from_slice(&s.digits.to_le_bytes());
    buf.extend_from_slice(&(s.base_sec as u32).to_le_bytes());
    buf.extend_from_slice(&(s.bars.len() as u64).to_le_bytes());
    for b in &s.bars {
        buf.extend_from_slice(&b.t.to_le_bytes());
        for x in [b.o, b.h, b.l, b.c, b.v] {
            buf.extend_from_slice(&x.to_le_bytes());
        }
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, buf)?;
    fs::rename(tmp, path)
}

fn read_cache(path: &Path) -> Option<Series> {
    let buf = fs::read(path).ok()?;
    if buf.len() < 16 {
        return None;
    }
    let u32_at = |i: usize| u32::from_le_bytes(buf[i..i + 4].try_into().unwrap());
    let digits = u32_at(0);
    let base_sec = u32_at(4) as i64;
    let n = usize::try_from(u64::from_le_bytes(buf[8..16].try_into().unwrap())).ok()?;
    if n.checked_mul(48).and_then(|x| x.checked_add(16)) != Some(buf.len()) {
        return None;
    }
    let f = |i: usize| f64::from_le_bytes(buf[i..i + 8].try_into().unwrap());
    let mut bars = Vec::with_capacity(n);
    for k in 0..n {
        let i = 16 + k * 48;
        bars.push(Bar {
            t: i64::from_le_bytes(buf[i..i + 8].try_into().unwrap()),
            o: f(i + 8),
            h: f(i + 16),
            l: f(i + 24),
            c: f(i + 32),
            v: f(i + 40),
        });
    }
    Some(Series { bars, digits, base_sec })
}

/// Loads a symbol from its CSV files, using `cache_dir` to skip re-parsing.
pub fn load_symbol(name: &str, files: &[String], cache_dir: &Path) -> Result<Series, String> {
    let key = format!("v2\n{}", cache_key(files));
    let bin = cache_dir.join(format!("{name}.bin"));
    let keyf = cache_dir.join(format!("{name}.key"));
    if fs::read_to_string(&keyf).ok().as_deref() == Some(key.as_str()) {
        if let Some(s) = read_cache(&bin) {
            return Ok(s);
        }
    }
    let mut parsed = Vec::new();
    for f in files {
        let (bars, d) = parse_file(Path::new(f))?;
        if !bars.is_empty() {
            parsed.push((base_resolution(&bars), bars, d));
        }
    }
    // Several exports of one symbol may be different timeframes (e.g. _M1 and _H1): merge only
    // the finest ones, so coarse bars never mix with M1 bars at the same timestamp.
    let finest = parsed.iter().map(|p| p.0).min().unwrap_or(60);
    let digits = parsed.iter().filter(|p| p.0 == finest).map(|p| p.2).max().unwrap_or(0);
    let parts: Vec<Vec<Bar>> = parsed.into_iter().filter(|p| p.0 == finest).map(|p| p.1).collect();
    let mut bars = merge(parts);
    if bars.is_empty() {
        return Err(format!("no bars found for {name}"));
    }
    let base_sec = base_resolution(&bars);
    trim_coarse_prefix(&mut bars, base_sec);
    let s = Series { bars, digits, base_sec };
    let _ = fs::create_dir_all(cache_dir);
    if write_cache(&bin, &s).is_ok() {
        let _ = fs::write(&keyf, key);
    }
    Ok(s)
}

/// Timeframe ids used across the app.
pub const TIMEFRAMES: &[&str] = &["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1", "MN"];

pub fn tf_seconds(tf: &str) -> Option<i64> {
    Some(match tf {
        "M1" => 60,
        "M5" => 300,
        "M15" => 900,
        "M30" => 1800,
        "H1" => 3600,
        "H4" => 14400,
        "D1" => 86400,
        "W1" => 7 * 86400,
        "MN" => 30 * 86400,
        _ => return None,
    })
}

fn bucket(tf: &str, secs: i64, t: i64) -> i64 {
    match tf {
        "W1" => {
            // Weeks start on Monday. 1970-01-01 was a Thursday.
            let day = t.div_euclid(86400);
            let wd = (day + 3).rem_euclid(7);
            (day - wd) * 86400
        }
        "MN" => {
            let (y, m, _) = civil_from_days(t.div_euclid(86400));
            days_from_civil(y, m, 1) * 86400
        }
        _ => t - t.rem_euclid(secs),
    }
}

// ---- session-anchored candles --------------------------------------------------------------
// Gold trades 18:00 to 17:00 New York time. Charts built on that session open their 4H candles at
// 18:00, 22:00, 02:00 ... New York time, which on a broker's server clock moves when New York and
// the server change daylight saving on different dates.

/// Unix time of the n-th (1-based) Sunday of a month, or the last one when n == 0, at 00:00 UTC.
fn sunday(y: i64, m: i64, n: i64) -> i64 {
    if n == 0 {
        let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
        let last = days_from_civil(ny, nm, 1) - 1;
        let wd = (last + 4).rem_euclid(7); // 0 = Sunday
        return (last - wd) * 86400;
    }
    let first = days_from_civil(y, m, 1);
    let wd = (first + 4).rem_euclid(7);
    (first + (7 - wd) % 7 + 7 * (n - 1)) * 86400
}

/// US daylight saving: 2nd Sunday of March 02:00 local to 1st Sunday of November 02:00 local.
pub fn us_dst(utc: i64) -> bool {
    let (y, _, _) = civil_from_days(utc.div_euclid(86400));
    utc >= sunday(y, 3, 2) + 7 * 3600 && utc < sunday(y, 11, 1) + 6 * 3600
}

/// EU summer time: last Sunday of March 01:00 UTC to last Sunday of October 01:00 UTC.
pub fn eu_dst(utc: i64) -> bool {
    let (y, _, _) = civil_from_days(utc.div_euclid(86400));
    utc >= sunday(y, 3, 0) + 3600 && utc < sunday(y, 10, 0) + 3600
}

fn ny_offset(utc: i64) -> i64 {
    if us_dst(utc) { -4 * 3600 } else { -5 * 3600 }
}

/// Offset of the broker's server clock from UTC. Zones: UTC, EET (UTC+2/+3 with EU summer
/// time, most MT5 brokers), nyclose (New York + 7h) or a fixed UTC+x / UTC-x.
pub fn server_offset(server_t: i64, zone: &str) -> i64 {
    match zone {
        "EET" => if eu_dst(server_t - 2 * 3600) { 3 * 3600 } else { 2 * 3600 },
        "nyclose" => ny_offset(server_t - 2 * 3600) + 7 * 3600,
        z => z
            .strip_prefix("UTC")
            .and_then(|h| h.parse::<f64>().ok())
            .map(|h| (h * 3600.0).round() as i64)
            .unwrap_or(0),
    }
}

/// How candles of a timeframe are cut. `Server`: on the server clock (as MT5 does).
/// `NewYork18`: 4H candles start at 18:00 New York (the gold session open).
#[derive(Clone, Debug, PartialEq)]
pub enum Session {
    Server,
    NewYork18 { zone: String },
}

impl Session {
    /// Parses "server" or "ny18:<zone>" (e.g. "ny18:EET").
    pub fn parse(s: Option<&str>) -> Session {
        match s.and_then(|s| s.strip_prefix("ny18:")) {
            Some(z) => Session::NewYork18 { zone: z.to_string() },
            None => Session::Server,
        }
    }
    pub fn key(&self) -> String {
        match self {
            Session::Server => "server".into(),
            Session::NewYork18 { zone } => format!("ny18:{zone}"),
        }
    }
}

fn session_bucket(tf: &str, secs: i64, t: i64, session: &Session) -> i64 {
    match (tf, session) {
        ("H4", Session::NewYork18 { zone }) => {
            let utc = t - server_offset(t, zone);
            let ny = utc + ny_offset(utc);
            // 18:00 is 2h past a multiple of 4h, so candles start at 18, 22, 02, 06, 10, 14 New York.
            t - (ny - 2 * 3600).rem_euclid(4 * 3600)
        }
        _ => bucket(tf, secs, t),
    }
}

pub fn resample(bars: &[Bar], tf: &str) -> Vec<Bar> {
    resample_session(bars, tf, &Session::Server)
}

pub fn resample_session(bars: &[Bar], tf: &str, session: &Session) -> Vec<Bar> {
    let secs = tf_seconds(tf).unwrap_or(60);
    let mut out: Vec<Bar> = Vec::with_capacity(bars.len() / (secs / 60).max(1) as usize + 1);
    for b in bars {
        let k = session_bucket(tf, secs, b.t, session);
        match out.last_mut() {
            Some(last) if last.t == k => {
                last.h = last.h.max(b.h);
                last.l = last.l.min(b.l);
                last.c = b.c;
                last.v += b.v;
            }
            _ => out.push(Bar { t: k, ..*b }),
        }
    }
    out
}

#[derive(Serialize, Default)]
pub struct BarsOut {
    pub t: Vec<i64>,
    pub o: Vec<f64>,
    pub h: Vec<f64>,
    pub l: Vec<f64>,
    pub c: Vec<f64>,
    pub v: Vec<f64>,
    /// True when no older bars exist before the first returned bar.
    pub at_start: bool,
    /// True when no newer bars exist after the last returned bar.
    pub at_end: bool,
}

// ---- trade outcomes -----------------------------------------------------------------------

#[derive(Deserialize, Clone, Debug)]
pub struct TradeIn {
    pub id: String,
    pub long: bool,
    /// Entry time and end of the position (server time).
    pub t0: i64,
    pub t1: i64,
    pub entry: f64,
    pub stop: f64,
    pub target: f64,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct TradeOut {
    pub id: String,
    /// unfilled | tp | sl | open (neither hit by the end of the position)
    pub result: &'static str,
    pub fill_t: Option<i64>,
    pub exit_t: Option<i64>,
    /// R at the exit (tp = reward/risk, sl = -1, open = marked at the last close).
    pub r: Option<f64>,
    /// Best excursion in R from the fill until the stop is hit or the position ends (also after
    /// the target, as max_R in the bias research scripts).
    pub max_r: Option<f64>,
}

/// Plays a position through the base (M1) bars: fill when price trades at the entry, then
/// whichever of stop or target is touched first. A bar touching both counts as the stop.
pub fn trade_outcome(bars: &[Bar], base_sec: i64, tr: &TradeIn) -> TradeOut {
    let risk = (tr.entry - tr.stop).abs();
    let mut out = TradeOut { id: tr.id.clone(), result: "unfilled", fill_t: None, exit_t: None, r: None, max_r: None };
    let start = bars.partition_point(|b| b.t + base_sec <= tr.t0);
    let end_t = tr.t1.max(tr.t0);
    let mut i = start;
    while i < bars.len() && bars[i].t <= end_t {
        if bars[i].l <= tr.entry && tr.entry <= bars[i].h {
            break;
        }
        i += 1;
    }
    if i >= bars.len() || bars[i].t > end_t {
        return out;
    }
    out.fill_t = Some(bars[i].t);
    let rr = if risk > 0.0 { (tr.target - tr.entry).abs() / risk } else { 0.0 };
    let mut best = 0.0f64;
    let mut last_close = tr.entry;
    while i < bars.len() && bars[i].t <= end_t {
        let b = &bars[i];
        let (fav, stop_hit, tp_hit) = if tr.long {
            (b.h - tr.entry, b.l <= tr.stop, b.h >= tr.target)
        } else {
            (tr.entry - b.l, b.h >= tr.stop, b.l <= tr.target)
        };
        if stop_hit {
            if out.result == "unfilled" {
                out.result = "sl";
                out.exit_t = Some(b.t);
                out.r = Some(-1.0);
            }
            break;
        }
        if risk > 0.0 {
            best = best.max(fav / risk);
        }
        if tp_hit && out.result == "unfilled" {
            out.result = "tp";
            out.exit_t = Some(b.t);
            out.r = Some(rr);
        }
        last_close = b.c;
        i += 1;
    }
    if out.result == "unfilled" {
        out.result = "open";
        if risk > 0.0 {
            let m = if tr.long { last_close - tr.entry } else { tr.entry - last_close };
            out.r = Some(m / risk);
        }
    }
    out.max_r = if risk > 0.0 { Some(best) } else { None };
    out
}

/// Picks a window of bars. mode: latest | before | after | around (relative to `t`).
pub fn window(bars: &[Bar], mode: &str, t: Option<i64>, count: usize) -> BarsOut {
    let n = bars.len();
    let idx = |t: i64| bars.partition_point(|b| b.t < t); // first bar with time >= t
    let (lo, hi) = match (mode, t) {
        ("before", Some(t)) => {
            let hi = idx(t);
            (hi.saturating_sub(count), hi)
        }
        ("after", Some(t)) => {
            let lo = bars.partition_point(|b| b.t <= t);
            (lo, (lo + count).min(n))
        }
        ("around", Some(t)) => {
            let mid = idx(t).min(n);
            let lo = mid.saturating_sub(count / 2);
            let hi = (lo + count).min(n);
            (hi.saturating_sub(count), hi)
        }
        _ => (n.saturating_sub(count), n),
    };
    let s = &bars[lo..hi];
    BarsOut {
        t: s.iter().map(|b| b.t).collect(),
        o: s.iter().map(|b| b.o).collect(),
        h: s.iter().map(|b| b.h).collect(),
        l: s.iter().map(|b| b.l).collect(),
        c: s.iter().map(|b| b.c).collect(),
        v: s.iter().map(|b| b.v).collect(),
        at_start: lo == 0,
        at_end: hi == n,
    }
}

// ---- bar replay -----------------------------------------------------------------------------

/// Close time of `frame[i]`: the end of its last base bar (so weekends and data gaps are skipped).
pub fn bar_end(base: &[Bar], base_sec: i64, frame: &[Bar], i: usize) -> i64 {
    let next = frame.get(i + 1).map(|b| b.t).unwrap_or(i64::MAX);
    let j = base.partition_point(|b| b.t < next);
    match j.checked_sub(1).and_then(|j| base.get(j)) {
        Some(b) => b.t + base_sec,
        None => frame[i].t + base_sec,
    }
}

/// Moves the replay cut. `action`: start (`cut` is a bar time on `frame`: show up to the end of
/// that bar), next / prev (one bar of `step`, a frame of the same symbol), anything else keeps it.
pub fn replay_move(base: &[Bar], base_sec: i64, frame: &[Bar], step: &[Bar], cut: i64, action: &str) -> i64 {
    let last = base.last().map(|b| b.t + base_sec).unwrap_or(cut);
    let new = match action {
        "start" => match frame.partition_point(|b| b.t <= cut).checked_sub(1) {
            Some(i) => bar_end(base, base_sec, frame, i),
            None if !frame.is_empty() => bar_end(base, base_sec, frame, 0),
            None => cut,
        },
        "next" | "prev" => {
            // The step bar the cut is in (the last one that opened before it).
            match step.partition_point(|b| b.t < cut).checked_sub(1) {
                None if action == "next" && !step.is_empty() => bar_end(base, base_sec, step, 0),
                None => cut,
                Some(k) if action == "next" => {
                    let e = bar_end(base, base_sec, step, k);
                    if cut < e { e } else if k + 1 < step.len() { bar_end(base, base_sec, step, k + 1) } else { cut }
                }
                Some(k) => if k >= 1 { bar_end(base, base_sec, step, k - 1) } else { cut },
            }
        }
        _ => cut,
    };
    new.min(last)
}

/// The `count` bars of `frame` that exist at time `cut`. The last one is rebuilt from the base
/// bars that closed by then, so a higher timeframe shows its candle forming.
pub fn replay_window(base: &[Bar], base_sec: i64, frame: &[Bar], cut: i64, count: usize) -> BarsOut {
    let k = frame.partition_point(|b| b.t < cut);
    let lo = k.saturating_sub(count);
    let mut out: Vec<Bar> = frame[lo..k].to_vec();
    if k > 0 && bar_end(base, base_sec, frame, k - 1) > cut {
        let start = frame[k - 1].t;
        let a = base.partition_point(|b| b.t < start);
        let z = base.partition_point(|b| b.t + base_sec <= cut);
        out.pop();
        if a < z {
            let mut p = Bar { t: start, ..base[a] };
            for b in &base[a + 1..z] {
                p.h = p.h.max(b.h);
                p.l = p.l.min(b.l);
                p.c = b.c;
                p.v += b.v;
            }
            out.push(p);
        }
    }
    BarsOut {
        t: out.iter().map(|b| b.t).collect(),
        o: out.iter().map(|b| b.o).collect(),
        h: out.iter().map(|b| b.h).collect(),
        l: out.iter().map(|b| b.l).collect(),
        c: out.iter().map(|b| b.c).collect(),
        v: out.iter().map(|b| b.v).collect(),
        at_start: lo == 0,
        at_end: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b(t: i64, o: f64, h: f64, l: f64, c: f64) -> Bar {
        Bar { t, o, h, l, c, v: 1.0 }
    }

    #[test]
    fn replay_partial_candles() {
        // M1 bars 10:00..10:59 and 11:00..11:59, then a gap to 13:00..13:59 (no 12:00 data).
        let base: Vec<Bar> = (0..60)
            .map(|m| 10 * 3600 + m * 60)
            .chain((0..60).map(|m| 11 * 3600 + m * 60))
            .chain((0..60).map(|m| 13 * 3600 + m * 60))
            .map(|t| b(t, t as f64, t as f64 + 5.0, t as f64 - 5.0, t as f64 + 1.0))
            .collect();
        let h1 = resample(&base, "H1");
        let m15 = resample(&base, "M15");
        // Start on the 11:00 H1 bar: shows up to 12:00.
        let cut = replay_move(&base, 60, &h1, &h1, 11 * 3600 + 120, "start");
        assert_eq!(cut, 12 * 3600);
        let w = replay_window(&base, 60, &h1, cut, 100);
        assert_eq!(w.t, vec![10 * 3600, 11 * 3600]);
        // Stepping 15 minutes skips the missing 12:00 hour: the first 13:00 quarter.
        let cut = replay_move(&base, 60, &h1, &m15, cut, "next");
        assert_eq!(cut, 13 * 3600 + 900);
        let w = replay_window(&base, 60, &h1, cut, 100);
        assert_eq!(w.t.len(), 3);
        // The forming 13:00 H1 candle only holds 13:00..13:14.
        let last_m1 = (13 * 3600 + 14 * 60) as f64;
        assert_eq!(w.c[2], last_m1 + 1.0);
        assert_eq!(w.h[2], last_m1 + 5.0);
        assert_eq!(w.o[2], (13 * 3600) as f64);
        // Back one quarter, then forward on H1: completes the 13:00 candle.
        assert_eq!(replay_move(&base, 60, &h1, &m15, cut, "prev"), 12 * 3600);
        let end = replay_move(&base, 60, &h1, &h1, cut, "next");
        assert_eq!(end, 14 * 3600);
        assert_eq!(replay_window(&base, 60, &h1, end, 100).c[2], (13 * 3600 + 59 * 60) as f64 + 1.0);
        // At the end of the data it stays put.
        assert_eq!(replay_move(&base, 60, &h1, &h1, end, "next"), end);
        // Count limits from the left.
        let w = replay_window(&base, 60, &m15, end, 2);
        assert_eq!(w.t, vec![13 * 3600 + 1800, 13 * 3600 + 2700]);
        assert!(!w.at_start && w.at_end);
    }

    #[test]
    fn civil_roundtrip() {
        for d in [-1000, 0, 1, 17000, 20000, 20800] {
            let (y, m, dd) = civil_from_days(d);
            assert_eq!(days_from_civil(y, m, dd), d);
        }
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(parse_time("2018.01.02", "00:00:00"), Some(1514851200));
    }

    #[test]
    fn resample_h1_and_week() {
        let base = 1514851200; // Tue 2018-01-02 00:00
        let bars: Vec<Bar> = (0..120).map(|i| b(base + i * 60, 1.0 + i as f64, 2.0 + i as f64, 0.5, 1.5 + i as f64)).collect();
        let h1 = resample(&bars, "H1");
        assert_eq!(h1.len(), 2);
        assert_eq!(h1[0].o, 1.0);
        assert_eq!(h1[0].c, 1.5 + 59.0);
        assert_eq!(h1[0].h, 2.0 + 59.0);
        assert_eq!(h1[1].t, base + 3600);
        let w = resample(&bars, "W1");
        assert_eq!(w.len(), 1);
        assert_eq!(w[0].t, base - 86400); // Monday 2018-01-01
        let mn = resample(&bars, "MN");
        assert_eq!(mn[0].t, days_from_civil(2018, 1, 1) * 86400);
    }

    #[test]
    fn trade_outcomes() {
        // price walks 100, 101, ... 110 then back down
        let path = [100.0, 102.0, 104.0, 106.0, 103.0, 99.0, 95.0];
        let bars: Vec<Bar> = path.iter().enumerate().map(|(i, &p)| b(i as i64 * 60, p, p + 0.5, p - 0.5, p)).collect();
        let long = TradeIn { id: "a".into(), long: true, t0: 0, t1: 600, entry: 100.0, stop: 98.0, target: 104.0 };
        let o = trade_outcome(&bars, 60, &long);
        assert_eq!((o.result, o.exit_t, o.r), ("tp", Some(120), Some(2.0)));
        // max R keeps counting after the target until the stop (98) is hit: best high 106.5 -> 3.25R
        assert_eq!(o.max_r, Some(3.25));
        let short = TradeIn { id: "b".into(), long: false, t0: 0, t1: 600, entry: 102.0, stop: 107.0, target: 96.0 };
        let o = trade_outcome(&bars, 60, &short);
        assert_eq!((o.result, o.fill_t, o.exit_t), ("tp", Some(60), Some(360)));
        let stopped = TradeIn { id: "c".into(), long: true, t0: 180, t1: 600, entry: 106.0, stop: 104.0, target: 112.0 };
        assert_eq!(trade_outcome(&bars, 60, &stopped).result, "sl");
        let never = TradeIn { id: "d".into(), long: true, t0: 0, t1: 600, entry: 120.0, stop: 118.0, target: 124.0 };
        assert_eq!(trade_outcome(&bars, 60, &never).result, "unfilled");
    }

    #[test]
    fn dst_rules() {
        let at = |y: i64, m: i64, d: i64, h: i64| days_from_civil(y, m, d) * 86400 + h * 3600;
        assert!(!us_dst(at(2026, 3, 8, 6)) && us_dst(at(2026, 3, 8, 7))); // 2nd Sun Mar, 02:00 EST
        assert!(us_dst(at(2026, 11, 1, 5)) && !us_dst(at(2026, 11, 1, 6))); // 1st Sun Nov, 02:00 EDT
        assert!(!eu_dst(at(2026, 3, 29, 0)) && eu_dst(at(2026, 3, 29, 1))); // last Sun Mar
        assert!(eu_dst(at(2026, 10, 25, 0)) && !eu_dst(at(2026, 10, 25, 1))); // last Sun Oct
    }

    #[test]
    fn gold_h4_starts_at_new_york_18() {
        // Server clock = EET. The session opens 01:00 server, but 00:00 in the US/EU DST gap weeks.
        let s = Session::parse(Some("ny18:EET"));
        let srv = |y: i64, m: i64, d: i64, h: i64, mi: i64| days_from_civil(y, m, d) * 86400 + h * 3600 + mi * 60;
        let k = |t| session_bucket("H4", 14400, t, &s);
        for (y, m, d) in [(2026, 12, 1), (2026, 7, 7)] {
            // winter and summer: candles at 01, 05, 09, 13, 17, 21 server
            assert_eq!(k(srv(y, m, d, 1, 0)), srv(y, m, d, 1, 0));
            assert_eq!(k(srv(y, m, d, 4, 59)), srv(y, m, d, 1, 0));
            assert_eq!(k(srv(y, m, d, 5, 0)), srv(y, m, d, 5, 0));
            assert_eq!(k(srv(y, m, d, 23, 59)), srv(y, m, d, 21, 0));
        }
        // 2026-03-16: US on summer time, EU not yet: session opens 00:00 server
        assert_eq!(k(srv(2026, 3, 16, 0, 0)), srv(2026, 3, 16, 0, 0));
        assert_eq!(k(srv(2026, 3, 16, 4, 0)), srv(2026, 3, 16, 4, 0));
        // server mode keeps the plain server-clock candles
        assert_eq!(session_bucket("H4", 14400, srv(2026, 12, 1, 1, 0), &Session::Server), srv(2026, 12, 1, 0, 0));
    }

    #[test]
    fn trims_coarse_prefix() {
        let mut bars = vec![b(0, 1., 1., 1., 1.), b(86400, 1., 1., 1., 1.)];
        bars.extend((0..50).map(|i| b(200000 + i * 60, 1., 1., 1., 1.)));
        let base = base_resolution(&bars);
        assert_eq!(base, 60);
        trim_coarse_prefix(&mut bars, base);
        assert_eq!(bars[0].t, 200000);
    }

    #[test]
    fn windows() {
        let bars: Vec<Bar> = (0..100).map(|i| b(i * 60, 1., 1., 1., 1.)).collect();
        let w = window(&bars, "latest", None, 10);
        assert_eq!(w.t.len(), 10);
        assert!(w.at_end && !w.at_start);
        let w = window(&bars, "before", Some(60 * 5), 10);
        assert_eq!(w.t, vec![0, 60, 120, 180, 240]);
        assert!(w.at_start);
        let w = window(&bars, "after", Some(60 * 95), 10);
        assert_eq!(w.t.len(), 4);
        let w = window(&bars, "around", Some(60 * 50), 10);
        assert_eq!(w.t[0], 45 * 60);
    }
}
