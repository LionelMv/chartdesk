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

- Reads MT5 "Export bars" CSV files from `~/Documents` (or the `data` folder in the config file below, or `CHARTDESK_DATA=/path`).
  They are too big for git (100+ MB), so each computer needs its own export.
  The symbol is the file name up to the first `_`. Several files of one symbol are merged; if they are
  different timeframes, only the finest (normally M1) is used. Tick exports are ignored.
- Coarser history at the start of an export (daily/hourly rows before the M1 data begins) is dropped,
  so every timeframe is built from the same M1 data. Times are broker server time.
- The first load of a symbol parses the CSV (a few seconds); later loads use a binary cache.

## Where your work is saved

The **journal home**, outside this repo so personal markings never end up in the code's git. It is, in order:
`CHARTDESK_HOME`, else `"home"` in `~/.config/chartdesk/config.json`, else `~/Documents/ChartDesk/`.
On this setup it is `backup-sync/chartdesk/`, so the journal travels with that repo (see *Another computer*).

- `drawings/<SYMBOL>.json` – all drawings. Each has a `summary` with exact prices/times (for AI) plus the raw fields the app uses.
  Characters a file name can't hold are encoded (`EURUSD+` → `EURUSD-x2b-.json`).
- `settings/settings.json` – favorites, templates, last-used styles, chart settings.
- If a file can't be read, the app keeps a copy (`*.broken-<time>.json`) and tells you in the status bar, so nothing is overwritten.
- `journal/` – CSV exports (below). A `.gitignore` there keeps machine-local files out of git.
- Not in the journal home: the binary bar cache (`~/.cache/chartdesk`, safe to delete) and
  `~/.local/state/chartdesk/view.json` (what is on screen, for the MCP server).
- The app reloads a drawings file that changed on disk (an agent's proposal, a `git pull`) within 2 s,
  and a save keeps what changed outside meanwhile (added, edited or removed drawings); both programs
  write under a lock file.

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
- A long/short position shows on the timeframe it was drawn on and every lower one, never higher. Its Long, Target and Stop labels appear only while it is selected.
- On a higher timeframe, a point drawn inside a candle sits on that candle.

## Journal and overlays

- **Role and day:** every drawing can carry a journal role (key level, T1–T3, wrong-if, range high/low,
  bias bullish/bearish), set from the drawing toolbar, and a trading day (UTC+3), set in its Journal tab.
  New drawings get the day you are looking at. Long/short positions also take an idea, model and notes.
- **Exports:** every change rewrites `~/Documents/ChartDesk/journal/<SYMBOL>_levels.csv` (one row per drawing)
  and `<SYMBOL>_trades.csv` (one row per long/short, with the result replayed on M1 data: target or stop first).
  `README.txt` in that folder describes the columns.
- **Overlays** (top bar): Asia high/low (from the session open through the 08:45 15m candle: 01:00–09:00 UTC+3, 02:00–10:00 when US summer time is off), the trading window (07:00–14:00 UTC+3, 08:00–15:00
  when US summer time is off), CRT markers on candle 2 (in / eng / out, H = hammer, IH = inverted hammer) and
  swing highs/lows (intact, swept = wick and close back, broken = body close).

## Bar replay

- **Replay** (top bar), then click a candle: everything after it is hidden. Typing a date in **Go to** during replay restarts it there.
- Step forward / back with the buttons or **Shift+→ / Shift+←**; play runs one step every 0.1–3 s.
- **Step** sets how far one step moves: one candle of the chart's timeframe, or a fixed one (e.g. 15m while watching 4H).
- Switching timeframe keeps the replay time. A higher-timeframe candle is rebuilt from M1, so it forms as you step (a 4H candle at 10:15 holds only 09:00–10:14).
- Overlays (Asia high/low, CRT, swings) only see the revealed candles. Drawings work as usual and are saved.
- The ✕ leaves replay and shows all the data around the replay time.
- `view.json` (and the MCP `status` tool) carries the replay time, so an agent knows not to reveal later prices.

## 4H candles and the gold session

Gold trades from 18:00 to 17:00 New York time. For gold symbols (names starting with `XAU`) the app cuts
4H candles at the session open: 18:00, 22:00, 02:00, 06:00, 10:00 and 14:00 New York time. On a broker
server clock of UTC+2/+3 that is 01:00, 05:00 … all year, and 00:00, 04:00 … in the few weeks when the
US and Europe are on different summer-time dates. MT5's built-in H4 is cut at server midnight instead.
Change it per symbol in Chart settings → Time zone → "4H candles". It needs the right "Data time zone".

## AI agents (MCP server)

`mcp/` is an MCP server that lets an AI agent work with the journal through tools instead of guessing
from screenshots. It runs without the app open, uses the app's own candle code (same 4H grid) and takes
and gives times in UTC+3.

| Tool | What it does |
|---|---|
| `status` | paths, symbols, what is on screen in the app, setup problems and how to fix them |
| `list_days`, `get_day` | days with markings; one day's bias, levels by role, trades with replayed results, Asia range, previous day, 4H candles |
| `get_drawings` | drawings with exact prices, filter by day range / role |
| `get_candles` | OHLC on the app's grid (max 500) |
| `find_setups` | CRTs (inside / engulf / outside, hammers) and swings (intact / swept / broken) |
| `replay_trade` | entry, stop, target on M1: result, R, max R |
| `propose_drawing`, `remove_proposal` | draw a level on the chart (orange, tagged **AI**) for you to Accept or delete; agents can only remove their own unaccepted proposals |

Set up on a computer (builds it, installs `~/.local/bin/chartdesk-mcp`, writes the config, registers it
with Claude Code for all folders):

```bash
mcp/setup.sh                      # finds backup-sync/chartdesk under ~; or: mcp/setup.sh <journal home> [<MT5 CSV folder>]
```

Needs only Rust (no Tauri libraries). Other MCP clients: command `~/.local/bin/chartdesk-mcp`, no arguments.
`chartdesk-mcp --status` shows what it found; `chartdesk-mcp --setup --home DIR --data DIR` changes it.

## Another computer

1. Clone both repos: this one (to e.g. `~/Documents/PROJECTS/chartdesk`) and `backup-sync` (to `~/Documents/backup-sync`).
2. Run `mcp/setup.sh`. For the chart app itself, also install the Tauri system libraries and Node (see *Run*).
3. Export M1 bars from MT5 into `~/Documents` (only needed for candles, setups and replays; drawings and
   the journal work without them).
4. Journal sync is git: `git pull` in backup-sync before a session, commit and push `chartdesk/` after.
   Work on one computer at a time; the files are plain JSON/CSV, so a conflict is readable.

## Roadmap

- Phase 2: multi-chart layout (bar replay is done).
- Later: live feed (OANDA practice API or broker), automated backtests.

## Licence (needs a decision)

This project has no licence yet, so nobody else has the right to use, copy or change the code. Before
sharing it or making the repository public, decide on a licence (for example MIT, or keep it private).

Third-party code keeps its own licence. The chart library used here (`lightweight-charts`, Apache 2.0)
asks apps that are distributed to users to include its attribution notice and a link to its creator's
website. The chart logo that did this is turned off, so if the app is ever given to other people, add
that notice somewhere users can see it (an About box is enough). See `node_modules/lightweight-charts/README.md`
("License") for the exact wording.
