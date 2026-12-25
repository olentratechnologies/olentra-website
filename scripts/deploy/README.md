# Auto-deploy (OCI Ampere server)

Production (web, admin, realtime, email) runs on the OCI Ampere server from a
Git checkout of `main` at `/home/ubuntu/olentra-website`. Every push to `main`
deploys itself:

1. GitHub runs the checks (`Repository checks`, `Realtime Server Checks`).
2. Every minute the server's `olentra-autodeploy.timer` runs
   [`autodeploy.sh`](autodeploy.sh). When `main` has moved and every check on
   the new commit passed, it pulls the commit and rebuilds **only what
   changed**:

   | Changed paths | Rebuilt and restarted |
   |---|---|
   | `apps/web/`, `packages/`, root `package*.json`, or a shared `backend/realtime-server/src/**/*.mjs` | `olentra-web` (:3000) |
   | `apps/admin/`, `packages/`, root `package*.json`, or a shared `backend/realtime-server/src/**/*.mjs` | `olentra-admin` (:3002) |
   | `backend/realtime-server/` | `olentra-realtime` (:3003) |
   | `backend/email-server/` | `olentra-email` (:3001) |
   | `backend/mcp-server/` | `olentra-mcp` (:3004), once its unit is installed |

3. Web and admin are built in `/home/ubuntu/olentra-build`, so the live site
   keeps serving until the new build is swapped in. Each service is
   health-checked after restart, and the previous build is put back if it
   fails.

A commit whose checks fail is not deployed; fix it with a new commit.
Each deploy also makes sure the AI resume review's file readers are installed
(`poppler-utils` for PDFs, `antiword` for old .doc files); without them every
resume goes to "Needs manual review".
Runtime secrets stay in the untracked `.env` files on the server.

## Day to day

```bash
# Watch deploys
ssh ubuntu@129.159.20.255 journalctl -u olentra-autodeploy -f
# Deploy right now instead of waiting up to a minute
ssh ubuntu@129.159.20.255 sudo systemctl start olentra-autodeploy
# Deploy a commit even though its checks failed
ssh ubuntu@129.159.20.255 'FORCE=1 ~/olentra-website/scripts/deploy/autodeploy.sh'
# Pause / resume auto-deploy
ssh ubuntu@129.159.20.255 sudo systemctl disable --now olentra-autodeploy.timer
ssh ubuntu@129.159.20.255 sudo systemctl enable --now olentra-autodeploy.timer
```

## One-time install

```bash
sudo cp ~/olentra-website/scripts/deploy/olentra-autodeploy.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now olentra-autodeploy.timer
```

### MCP server for AI agents (docs/agent-portal-connection.md)

Auto-deploy skips `backend/mcp-server/` until its unit is installed. The unit waits for the first
build (`ConditionPathExists`), so it can be installed before the code arrives:

```bash
sudo cp ~/olentra-website/scripts/deploy/olentra-mcp.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable olentra-mcp
```

Its public name, `mcp.olentratechnologies.com`, goes through the Cloudflare tunnel. Add
`- hostname: mcp.olentratechnologies.com` / `service: http://127.0.0.1:3004` above the catch-all
rule in `/etc/cloudflared/config.yml`, then:

```bash
sudo cloudflared tunnel route dns olentra-intelligence mcp.olentratechnologies.com
sudo systemctl restart cloudflared
```

### Admin MCP server (docs/admin-mcp-server.md, docs/staff-assistant.md)

The read-only server behind the assistant in the internship dashboard. It listens on 127.0.0.1:3005 only and has
no public name. Auto-deploy doesn't build it (the server has no Rust): after a change to
`backend/admin-mcp-server/` has reached `main`, build it on your computer and send it over:

```bash
rustup target add aarch64-unknown-linux-musl   # once
SSH_KEY=~/path/to/key scripts/deploy/admin-mcp.sh
```

It reads from the realtime server's staff API, which a drop-in switches on (once):

```bash
printf '[Service]\n# Staff API (docs/admin-mcp-server.md): loopback-only listener for the admin MCP server.\nEnvironment=STAFF_API_PORT=3014\n' \
  | sudo tee /etc/systemd/system/olentra-realtime.service.d/staff-api.conf
sudo systemctl daemon-reload && sudo systemctl restart olentra-realtime
```
