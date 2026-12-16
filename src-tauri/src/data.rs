//! Loading MT5 bar exports (CSV), caching them in a binary file, and
//! building higher timeframes from the base (usually M1) data.

use serde::Serialize;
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

pub fn resample(bars: &[Bar], tf: &str) -> Vec<Bar> {
    let secs = tf_seconds(tf).unwrap_or(60);
    let mut out: Vec<Bar> = Vec::with_capacity(bars.len() / (secs / 60).max(1) as usize + 1);
    for b in bars {
        let k = bucket(tf, secs, b.t);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn b(t: i64, o: f64, h: f64, l: f64, c: f64) -> Bar {
        Bar { t, o, h, l, c, v: 1.0 }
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
