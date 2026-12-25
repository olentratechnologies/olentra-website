#!/usr/bin/env bash
# Builds the admin MCP server (backend/admin-mcp-server) on this computer and puts it on the production
# server. Auto-deploy doesn't: the server has no Rust, and this program changes rarely. Run it after a
# change to backend/admin-mcp-server has reached main.
#
#   SSH_KEY=~/path/to/key scripts/deploy/admin-mcp.sh
#
# Needs rustup, and once: rustup target add aarch64-unknown-linux-musl
# The new program must answer /healthz, or the previous one is put back.
set -euo pipefail
cd "$(dirname "$0")/../.."
HOST="${OLENTRA_HOST:-ubuntu@129.159.20.255}"
TARGET=aarch64-unknown-linux-musl
SSH=(ssh -o BatchMode=yes ${SSH_KEY:+-i "$SSH_KEY"} "$HOST")

# Every dependency is pure Rust, so Rust's own linker is enough: no C compiler, and a static program.
(cd backend/admin-mcp-server && CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld \
  cargo build --locked --profile dist --target "$TARGET")
program="backend/admin-mcp-server/target/$TARGET/dist/olentra-admin-mcp"
sum="$(shasum -a 256 "$program" | cut -d' ' -f1)"

"${SSH[@]}" 'cat > /tmp/olentra-admin-mcp.new' < "$program"
"${SSH[@]}" 'cat > /tmp/olentra-admin-mcp.service' < scripts/deploy/olentra-admin-mcp.service
"${SSH[@]}" "SUM=$sum bash -s" <<'REMOTE'
set -euo pipefail
echo "$SUM  /tmp/olentra-admin-mcp.new" | sha256sum -c --quiet
bin=/usr/local/bin/olentra-admin-mcp
healthy() { for _ in $(seq 1 20); do curl -fsS --max-time 3 http://127.0.0.1:3005/healthz >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }
[ ! -f "$bin" ] || sudo cp -a "$bin" "$bin.previous"
sudo install -o root -g root -m 755 /tmp/olentra-admin-mcp.new "$bin.new"
sudo mv "$bin.new" "$bin"
sudo install -o root -g root -m 644 /tmp/olentra-admin-mcp.service /etc/systemd/system/olentra-admin-mcp.service
rm -f /tmp/olentra-admin-mcp.new /tmp/olentra-admin-mcp.service
sudo systemctl daemon-reload
sudo systemctl enable --quiet olentra-admin-mcp
sudo systemctl restart olentra-admin-mcp
if healthy; then echo "The admin MCP server is live."; exit 0; fi
sudo journalctl -u olentra-admin-mcp -n 20 --no-pager
if [ -f "$bin.previous" ]; then sudo mv "$bin.previous" "$bin"; sudo systemctl restart olentra-admin-mcp; echo "Health check failed; the previous program is back."
else sudo systemctl disable --now olentra-admin-mcp; echo "Health check failed; the service is stopped."; fi
exit 1
REMOTE
