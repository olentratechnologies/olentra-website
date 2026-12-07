#!/usr/bin/env bash
# Saves the Slack app's bot token and signing secret in the production server's .env and restarts the
# realtime server (docs/slack-integration.md). Run it from your own computer. Both values are pasted
# here hidden and sent over SSH on standard input, so they never show on screen, in shell history or
# in a process list. The old .env is kept as .env.bak-<time> on the server.
#
#   SLACK_TEAM_ID=T0123ABCD scripts/deploy/slack-env.sh        # production
#   SLACK_ENV_HOST=ubuntu@other-host scripts/deploy/slack-env.sh
#   SLACK_ENV_KEY=~/path/to/key scripts/deploy/slack-env.sh  # SSH key (default: ~/Documents/Ampere-private.key when it exists)
set -euo pipefail
host="${SLACK_ENV_HOST:-ubuntu@129.159.20.255}"
key="${SLACK_ENV_KEY:-$HOME/Documents/Ampere-private.key}"
ssh_opts=()
[[ -f "$key" ]] && ssh_opts=(-i "$key")
team="${SLACK_TEAM_ID:-}"

read -rsp "Slack bot token (OAuth & Permissions → Bot User OAuth Token, starts with xoxb-): " token; echo
[[ "$token" =~ ^xoxb-[A-Za-z0-9-]+$ ]] || { echo "That isn't a bot token: it starts with xoxb-. Nothing was changed." >&2; exit 1; }
read -rsp "Slack signing secret (Basic Information → App Credentials → Signing Secret): " secret; echo
[[ "$secret" =~ ^[A-Za-z0-9]{16,128}$ ]] || { echo "That doesn't look like a signing secret. Nothing was changed." >&2; exit 1; }
[[ -z "$team" || "$team" =~ ^[TE][A-Z0-9]{2,}$ ]] || { echo "SLACK_TEAM_ID should look like T0123ABCD. Nothing was changed." >&2; exit 1; }

echo "Saving the Slack settings on $host and restarting the realtime server…"
ssh ${ssh_opts[@]+"${ssh_opts[@]}"} "$host" bash -s <<REMOTE
set -euo pipefail
env_file=\$HOME/olentra-website/backend/realtime-server/.env
cp -p "\$env_file" "\$env_file.bak-\$(date +%Y%m%d%H%M%S)"
grep -vE '^(SLACK_ENABLED|SLACK_BOT_TOKEN|SLACK_SIGNING_SECRET|SLACK_TEAM_ID)=' "\$env_file" > "\$env_file.new" || true
{
  echo "SLACK_ENABLED=on"
  echo "SLACK_BOT_TOKEN=$token"
  echo "SLACK_SIGNING_SECRET=$secret"
  ${team:+echo "SLACK_TEAM_ID=$team"}
} >> "\$env_file.new"
chmod --reference="\$env_file" "\$env_file.new"
mv "\$env_file.new" "\$env_file"
sudo systemctl restart olentra-realtime
for attempt in \$(seq 1 40); do
  code=\$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' --data '{}' http://127.0.0.1:3003/integrations/slack/events || true)
  [ "\$code" = 401 ] && { echo "Slack is on: the events address checks Slack's signature now."; exit 0; }
  sleep 1
done
echo "The server restarted, but the Slack events address answered \$code instead of 401. Check: journalctl -u olentra-realtime -n 50" >&2
exit 1
REMOTE
