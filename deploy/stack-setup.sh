#!/usr/bin/env bash
# Installs or updates the full stack on an Ubuntu server (e.g. Oracle Cloud Always Free):
# Friday + the friday-app backend (Job Hunt API) + Postgres + Caddy (automatic HTTPS). See docs/deploy-oracle.md.
# Safe to run again: it pulls the latest code and restarts; it never overwrites .env files.
set -euo pipefail

FRIDAY_REPO="${FRIDAY_REPO:-https://github.com/kelepin13/friday.git}"
APP_REPO="${APP_REPO:-https://github.com/kelepin13/friday-app.git}"
FRIDAY_DIR="$HOME/friday"
APP_DIR="$HOME/friday-app"
STACK="$FRIDAY_DIR/deploy/stack"
BACKUPS="$HOME/friday-backups"

echo "==> Installing Docker and Git (Ubuntu packages)"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io docker-compose-v2 git cron openssl iptables-persistent >/dev/null
sudo systemctl enable --now docker >/dev/null

fetch() { # repo dir
  if [ -d "$2/.git" ]; then
    git -C "$2" pull --ff-only
  else
    local tmp; tmp="$(mktemp -d)"
    git clone --depth 1 "$1" "$tmp/repo"
    mkdir -p "$2"
    cp -rn "$tmp/repo/." "$2/"
    rm -rf "$tmp"
  fi
}
echo "==> Getting the code"
fetch "$FRIDAY_REPO" "$FRIDAY_DIR"
fetch "$APP_REPO" "$APP_DIR"

if [ ! -f "$FRIDAY_DIR/.env" ]; then
  cp "$FRIDAY_DIR/.env.example" "$FRIDAY_DIR/.env"
  echo "!! Created $FRIDAY_DIR/.env. Fill in GEMINI_API_KEY (and TELEGRAM_* if you keep Telegram), then run this again."
  exit 1
fi
chmod 600 "$FRIDAY_DIR/.env"

if [ ! -f "$STACK/.env" ]; then
  cp "$STACK/.env.example" "$STACK/.env"
  sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|; s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -hex 32)|" "$STACK/.env"
  chmod 600 "$STACK/.env"
  echo "!! Created $STACK/.env with fresh secrets. Fill in DOMAIN and OWNER_EMAIL (nano $STACK/.env), then run this again."
  exit 1
fi
grep -q '^DOMAIN=.\+' "$STACK/.env" && grep -q '^OWNER_EMAIL=.\+' "$STACK/.env" || { echo "!! Set DOMAIN and OWNER_EMAIL in $STACK/.env"; exit 1; }

echo "==> Opening ports 80 and 443 in the VM firewall"
# Oracle's Ubuntu images reject everything except SSH in iptables, on top of the cloud Security List.
for port in 80 443; do
  sudo iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null || sudo iptables -I INPUT 5 -p tcp --dport "$port" -j ACCEPT
done
sudo iptables -C INPUT -p udp --dport 443 -j ACCEPT 2>/dev/null || sudo iptables -I INPUT 5 -p udp --dport 443 -j ACCEPT
sudo netfilter-persistent save >/dev/null

if [ -f "$FRIDAY_DIR/docker-compose.yml" ] && sudo docker compose -f "$FRIDAY_DIR/docker-compose.yml" ps -q 2>/dev/null | grep -q .; then
  echo "==> Stopping the Telegram-only setup (its data stays in its own volume)"
  sudo docker compose -f "$FRIDAY_DIR/docker-compose.yml" down
fi

echo "==> Building and starting the stack"
cd "$STACK"
sudo docker compose up -d --build
sudo docker image prune -f >/dev/null

echo "==> Daily database backup at 03:30 into $BACKUPS (14 days kept)"
mkdir -p "$BACKUPS"
CRON_LINE="30 3 * * * cd $STACK && for db in friday jobhunt; do sudo docker compose exec -T db pg_dump -U friday -d \$db --clean | gzip > $BACKUPS/\$db-\$(date +\\%F).sql.gz; done && find $BACKUPS -name '*.sql.gz' -mtime +14 -delete"
( crontab -l 2>/dev/null | grep -v 'friday-backups' ; echo "$CRON_LINE" ) | crontab -

DOMAIN=$(grep '^DOMAIN=' "$STACK/.env" | cut -d= -f2-)
echo
echo "Done. In a minute, https://$DOMAIN should say \"Friday is running.\""
echo "Build the app with:  flutter run --dart-define=SERVER_URL=https://$DOMAIN"
echo "Logs:  cd $STACK && sudo docker compose logs -f friday caddy"
