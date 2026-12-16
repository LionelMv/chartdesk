# ChartDesk

Desktop charting (Rust + Tauri + the open-source Lightweight Charts library) where every drawing is saved with exact prices, so an AI agent can read your markings instead of guessing them from screenshots.

## Run

```bash
npm install          # first time only
npm run app          # start the desktop app (dev mode)
npm run build-app    # build an installable .deb (src-tauri/target/release/bundle/deb)
```

Needs Rust (rustup) and, on Ubuntu, the Tauri system libraries:
`sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev librsvg2-dev libssl-dev pkg-config libxdo-dev`

## Data

- Reads MT5 "Export bars" CSV files from `~/Documents` (override with `CHARTDESK_DATA=/path`).
  The symbol is the file name up to the first `_`. Several files of one symbol are merged; if they are
  different timeframes, only the finest (normally M1) is used. Tick exports are ignored.
- Coarser history at the start of an export (daily/hourly rows before the M1 data begins) is dropped,
  so every timeframe is built from the same M1 data. Times are broker server time.
- The first load of a symbol parses the CSV (a few seconds); later loads use a binary cache.

## Where your work is saved

`~/Documents/ChartDesk/` (override with `CHARTDESK_HOME`), outside this repo so it never ends up in git:

- `drawings/<SYMBOL>.json` – all drawings. Each has a `summary` with exact prices/times (for AI) plus the raw fields the app uses.
  Characters a file name can't hold are encoded (`EURUSD+` → `EURUSD-x2b-.json`).
- `settings/settings.json` – favorites, templates, last-used styles, chart settings.
- If a file can't be read, the app keeps a copy (`*.broken-<time>.json`) and tells you in the status bar, so nothing is overwritten.
- `cache/` – binary bar cache (safe to delete).

The **Copy for AI** button copies a plain-text list of all drawings with exact prices.

## Drawing keys

| Key | Action |
| --- | --- |
| Alt+T / Alt+H / Alt+J / Alt+V / Alt+F / Alt+Shift+R | Trend line / horizontal line / horizontal ray / vertical line / fib / rectangle |
| Ctrl (while placing or dragging) | Snap to the candle under the cursor: its high when above it, its low when below, else the nearest O/H/L/C (flips the magnet button) |
| Shift (while placing a trend line or fib) | Keep it level |
| Shift (while moving a drawing) | Move only horizontally or only vertically |
| Delete | Remove selected drawing |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+C, Ctrl+V | Clone |
| Esc | Cancel / back to cursor |
| Double-click | Edit text (text, rectangle, horizontal line labels) |

Right-click a tool (or click its star) to add it to the floating favorites bar.

## Templates and timeframes

- Each drawing has a list of timeframes it shows on (eye button on the drawing toolbar).
- The save button on the drawing toolbar saves the style, text, text position and timeframes as a named template; click a template to apply it.
- A new drawing reuses the last style you applied to that tool. Its timeframes carry over only if they include the timeframe you are on; otherwise it shows on the current timeframe only.
- On a higher timeframe, a point drawn inside a candle sits on that candle.

## Journal and overlays

- **Role and day:** every drawing can carry a journal role (key level, T1–T3, wrong-if, range high/low,
  bias bullish/bearish), set from the drawing toolbar, and a trading day (UTC+3), set in its Journal tab.
  New drawings get the day you are looking at. Long/short positions also take an idea, model and notes.
- **Exports:** every change rewrites `~/Documents/ChartDesk/journal/<SYMBOL>_levels.csv` (one row per drawing)
  and `<SYMBOL>_trades.csv` (one row per long/short, with the result replayed on M1 data: target or stop first).
  `README.txt` in that folder describes the columns.
- **Overlays** (top bar): Asia high/low (01:00–07:00 UTC+3), the trading window (07:00–14:00 UTC+3, 08:00–15:00
  when US summer time is off), CRT markers on candle 2 (in / eng / out, H = hammer, IH = inverted hammer) and
  swing highs/lows (intact, swept = wick and close back, broken = body close).

## 4H candles and the gold session

Gold trades from 18:00 to 17:00 New York time. For gold symbols (names starting with `XAU`) the app cuts
4H candles at the session open: 18:00, 22:00, 02:00, 06:00, 10:00 and 14:00 New York time. On a broker
server clock of UTC+2/+3 that is 01:00, 05:00 … all year, and 00:00, 04:00 … in the few weeks when the
US and Europe are on different summer-time dates. MT5's built-in H4 is cut at server midnight instead.
Change it per symbol in Chart settings → Time zone → "4H candles". It needs the right "Data time zone".

## Roadmap

- Phase 2: bar replay for backtesting, multi-chart layout.
- Later: live feed (OANDA practice API or broker), automated backtests.

## Licence (needs a decision)

This project has no licence yet, so nobody else has the right to use, copy or change the code. Before
sharing it or making the repository public, decide on a licence (for example MIT, or keep it private).

Third-party code keeps its own licence. The chart library used here (`lightweight-charts`, Apache 2.0)
asks apps that are distributed to users to include its attribution notice and a link to its creator's
website. The chart logo that did this is turned off, so if the app is ever given to other people, add
that notice somewhere users can see it (an About box is enough). See `node_modules/lightweight-charts/README.md`
("License") for the exact wording.
