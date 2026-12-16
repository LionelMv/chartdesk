# ChartDesk

Desktop charting (Rust + Tauri + TradingView's open-source Lightweight Charts) where every drawing is saved with exact prices, so an AI agent can read your markings instead of guessing them from screenshots.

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
- On a higher timeframe, a point drawn inside a candle sits on that candle (as in TradingView).

## Roadmap

- Phase 2: bar replay for backtesting, multi-chart layout.
- Later: live feed (OANDA practice API or broker), automated backtests.
