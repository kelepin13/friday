#!/usr/bin/env bash
# Installs or updates Friday on an Ubuntu server (e.g. an Oracle Cloud Always Free VM).
# Safe to run again: it updates the code and restarts, and never overwrites your .env.
set -euo pipefail

REPO="${FRIDAY_REPO:-https://github.com/kelepin13/friday.git}"
DIR="$HOME/friday"
BACKUPS="$HOME/friday-backups"

echo "==> Installing Docker and Git (Ubuntu packages)"
sudo apt-get update -qq
sudo apt-get install -y -qq docker.io docker-compose-v2 git cron >/dev/null
sudo systemctl enable --now docker >/dev/null

echo "==> Getting the code into $DIR"
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only
else
  # $DIR may already exist with only .env copied in: clone next to it, then move the code in.
  TMP="$(mktemp -d)"
  git clone --depth 1 "$REPO" "$TMP/friday"
  mkdir -p "$DIR"
  cp -rn "$TMP/friday/." "$DIR/"
  rm -rf "$TMP"
fi
cd "$DIR"

if [ ! -f .env ]; then
  cp .env.example .env
  echo
  echo "!! Created $DIR/.env from the example. Fill in TELEGRAM_BOT_TOKEN, GEMINI_API_KEY and POSTGRES_PASSWORD"
  echo "!! (nano $DIR/.env), then run this script again."
  exit 1
fi
chmod 600 .env

echo "==> Building and starting Friday"
sudo docker compose up -d --build
sudo docker image prune -f >/dev/null

echo "==> Daily database backup at 03:30 into $BACKUPS (14 days kept)"
mkdir -p "$BACKUPS"
CRON_LINE="30 3 * * * cd $DIR && sudo docker compose exec -T db pg_dump -U friday -d friday --clean | gzip > $BACKUPS/friday-\$(date +\\%F).sql.gz && find $BACKUPS -name 'friday-*.sql.gz' -mtime +14 -delete"
( crontab -l 2>/dev/null | grep -v 'friday-backups\|pg_dump -U friday' ; echo "$CRON_LINE" ) | crontab -

echo
echo "Done. Follow the logs with:  cd $DIR && sudo docker compose logs -f friday"
