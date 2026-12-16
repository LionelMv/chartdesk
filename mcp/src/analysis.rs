//! CRT and swing detection (same rules as the app's Overlays menu, src/overlays.ts).

use crate::data::Bar;

#[derive(Debug, Clone, PartialEq)]
pub struct Crt {
    pub i: usize,
    /// 1 = bullish (C2 swept C1's low), -1 = bearish (swept C1's high).
    pub dir: i8,
    /// inside | engulf | outside
    pub kind: &'static str,
    /// "" | hammer | inverted hammer
    pub hammer: &'static str,
}

/// CRT on candle i (C2) against i-1 (C1), as in backup-sync/mt5_gold_ea/crt (crt_engulf.py).
pub fn crt_at(b: &[Bar], i: usize) -> Option<Crt> {
    if i < 1 || i >= b.len() {
        return None;
    }
    let (c1, c2) = (&b[i - 1], &b[i]);
    let (hi, lo) = (c2.h > c1.h, c2.l < c1.l);
    // engulf = swept one side and closed beyond the other (both sides traded); outside = both sides
    // traded but closed inside C1 (direction = C2's colour); inside = one side swept, closed back in.
    let (dir, kind) = if hi && lo {
        if c2.c > c1.h {
            (1, "engulf")
        } else if c2.c < c1.l {
            (-1, "engulf")
        } else {
            (if c2.c >= c2.o { 1 } else { -1 }, "outside")
        }
    } else if hi && c2.c < c1.h {
        (-1, "inside")
    } else if lo && c2.c > c1.l {
        (1, "inside")
    } else {
        return None;
    };
    let body = (c2.c - c2.o).abs();
    let up = c2.h - c2.o.max(c2.c);
    let dn = c2.o.min(c2.c) - c2.l;
    let hammer = if c2.h > c2.l && dn >= 2.0 * body && up <= body {
        "hammer"
    } else if c2.h > c2.l && up >= 2.0 * body && dn <= body {
        "inverted hammer"
    } else {
        ""
    };
    Some(Crt { i, dir, kind, hammer })
}

#[derive(Debug, Clone, PartialEq)]
pub struct Swing {
    pub i: usize,
    pub high: bool,
    pub price: f64,
    /// First wick through that closed back (index), if any before a break.
    pub swept: Option<usize>,
    /// First close through (index).
    pub broken: Option<usize>,
}

/// Swing highs/lows with 2 candles each side.
pub fn swings(b: &[Bar]) -> Vec<Swing> {
    let n = b.len();
    let mut out = Vec::new();
    if n < 5 {
        return out;
    }
    for j in 2..n - 2 {
        for high in [true, false] {
            let v = |k: usize| if high { b[k].h } else { b[k].l };
            let x = v(j);
            let pivot = if high {
                x > v(j - 1) && x > v(j - 2) && x >= v(j + 1) && x >= v(j + 2)
            } else {
                x < v(j - 1) && x < v(j - 2) && x <= v(j + 1) && x <= v(j + 2)
            };
            if !pivot {
                continue;
            }
            let mut s = Swing { i: j, high, price: x, swept: None, broken: None };
            for (k, bar) in b.iter().enumerate().skip(j + 1) {
                let through = if high { bar.c > x } else { bar.c < x };
                if through {
                    s.broken = Some(k);
                    break;
                }
                let wick = if high { bar.h > x } else { bar.l < x };
                if wick && s.swept.is_none() {
                    s.swept = Some(k);
                }
            }
            out.push(s);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    fn bar(t: i64, o: f64, h: f64, l: f64, c: f64) -> Bar {
        Bar { t, o, h, l, c, v: 0.0 }
    }

    #[test]
    fn crt_kinds() {
        let c1 = bar(0, 10.0, 12.0, 8.0, 11.0);
        // sweeps the high, closes back inside -> bearish inside
        assert_eq!(crt_at(&[c1, bar(1, 11.0, 13.0, 9.0, 10.0)], 1).map(|c| (c.dir, c.kind)), Some((-1, "inside")));
        // sweeps the high, closes below C1's low -> bearish engulf
        assert_eq!(crt_at(&[c1, bar(1, 11.0, 13.0, 7.5, 7.8)], 1).map(|c| (c.dir, c.kind)), Some((-1, "engulf")));
        // sweeps the low and closes above C1's high -> bullish engulf
        assert_eq!(crt_at(&[c1, bar(1, 9.0, 13.0, 7.0, 12.5)], 1).map(|c| (c.dir, c.kind)), Some((1, "engulf")));
        // takes both sides, closes inside, green -> bullish outside
        assert_eq!(crt_at(&[c1, bar(1, 9.0, 13.0, 7.0, 11.5)], 1).map(|c| (c.dir, c.kind)), Some((1, "outside")));
        // breaks out above and closes above: no CRT
        assert_eq!(crt_at(&[c1, bar(1, 11.0, 14.0, 10.0, 13.5)], 1), None);
        // long lower wick, small body near the top -> hammer
        assert_eq!(crt_at(&[c1, bar(1, 9.6, 10.0, 7.0, 9.8)], 1).map(|c| c.hammer), Some("hammer"));
    }

    #[test]
    fn swing_status() {
        let hs = [10.0, 11.0, 15.0, 12.0, 11.0, 16.0, 13.0];
        let cs = [9.5, 10.5, 12.0, 11.0, 10.5, 14.0, 12.5];
        let b: Vec<Bar> = hs.iter().zip(cs).enumerate().map(|(i, (&h, c))| bar(i as i64, c, h, c - 1.0, c)).collect();
        let s = swings(&b).into_iter().find(|s| s.high && s.i == 2).unwrap();
        // candle 5 wicks to 16 (> 15) but closes 14 (< 15) -> swept, not broken
        assert_eq!((s.swept, s.broken), (Some(5), None));
    }
}
