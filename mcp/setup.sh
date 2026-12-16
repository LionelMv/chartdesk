#!/usr/bin/env bash
# Sets up the ChartDesk MCP server on this computer (Linux / macOS; Windows: see README).
#
#   mcp/setup.sh [JOURNAL_HOME] [MT5_CSV_FOLDER]
#
# JOURNAL_HOME defaults to the "chartdesk" folder of a backup-sync clone (searched under ~),
# MT5_CSV_FOLDER to ~/Documents. Builds the server, installs it to ~/.local/bin, writes the
# config file and registers it with Claude Code (user scope, so it works from any folder).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"

if ! command -v cargo >/dev/null; then
  echo "Rust is needed: install it from https://rustup.rs (curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh), then rerun." >&2
  exit 1
fi

home="${1:-}"
if [ -z "$home" ]; then
  for c in "$HOME/Documents/backup-sync/chartdesk" "$HOME/backup-sync/chartdesk"; do
    [ -d "$c/drawings" ] && home="$c" && break
  done
fi
if [ -z "$home" ]; then
  home="$(find "$HOME" -maxdepth 5 -type d -path '*backup-sync/chartdesk' 2>/dev/null | head -1 || true)"
fi
if [ -z "$home" ]; then
  echo "Could not find the journal (a backup-sync clone with a chartdesk/ folder)." >&2
  echo "Clone backup-sync first, or pass the folder: mcp/setup.sh /path/to/backup-sync/chartdesk" >&2
  exit 1
fi
data="${2:-$HOME/Documents}"

echo "Building the MCP server..."
cargo build --release --manifest-path "$here/Cargo.toml" -q
mkdir -p "$HOME/.local/bin"
install -m 755 "$here/target/release/chartdesk-mcp" "$HOME/.local/bin/chartdesk-mcp"
bin="$HOME/.local/bin/chartdesk-mcp"

echo "Journal home: $home"
echo "MT5 CSV folder: $data"
"$bin" --setup --home "$home" --data "$data" >/dev/null

if command -v claude >/dev/null; then
  claude mcp remove chartdesk --scope user >/dev/null 2>&1 || true
  claude mcp add chartdesk --scope user -- "$bin"
  echo "Registered with Claude Code as \"chartdesk\" (restart open Claude Code sessions to load it)."
else
  echo "Claude Code not found. To register by hand, add this MCP server: command = $bin (no arguments)."
fi

echo
"$bin" --status | awk '/"problems"/{p=1} p{print} p&&/]/{exit}'
echo "Done. Other MCP clients (e.g. Claude Desktop): command \"$bin\", no arguments."
