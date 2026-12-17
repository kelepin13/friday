# Run Friday 24/7 on Oracle Cloud (free)

With Telegram only, Friday makes **outgoing** connections (Telegram long polling, Gemini, Google), so the server needs no open ports, domain or HTTPS certificate (steps 1–4). For the mobile app, step 5 adds a free domain and HTTPS. Oracle Cloud's "Always Free" tier is enough for both.

## 1. Create the VM

1. Sign up at <https://www.oracle.com/cloud/free/> (a card is needed for verification; Always Free resources are not charged).
2. Console → **Compute → Instances → Create instance**.
   - Image: **Canonical Ubuntu 24.04**.
   - Shape: **Ampere VM.Standard.A1.Flex**, 1 OCPU and 6 GB RAM (inside the free allowance). If Ampere is "out of capacity" in your region, try again later or use **VM.Standard.E2.1.Micro** (1 GB RAM, also free; slower Docker builds).
   - Networking: keep the defaults (public IP).
   - SSH keys: **Generate a key pair** and download the private key, or paste your own public key.
3. Create, wait until it is **Running**, and copy the **Public IP address**.

> Oracle may reclaim Always Free instances it considers idle. Friday is light, so if that happens, upgrading the account to Pay-As-You-Go (free-tier resources stay free) avoids it. Check Oracle's current policy.

## 2. Copy your settings and connect

From your laptop, in the Friday folder:

```bash
chmod 600 ~/Downloads/ssh-key-*.key                    # the key you downloaded
ssh -i ~/Downloads/ssh-key-*.key ubuntu@<PUBLIC_IP> 'mkdir -p ~/friday'
scp -i ~/Downloads/ssh-key-*.key .env ubuntu@<PUBLIC_IP>:~/friday/.env
ssh -i ~/Downloads/ssh-key-*.key ubuntu@<PUBLIC_IP>
```

## 3. Install and start (on the server)

```bash
curl -fsSLO https://raw.githubusercontent.com/kelepin13/friday/main/deploy/oracle-setup.sh
less oracle-setup.sh          # read it first: it installs Docker from Ubuntu's repositories
bash oracle-setup.sh
```

The script:
- installs Docker and Git from Ubuntu's own repositories,
- clones (or updates) this repository into `~/friday` without touching your `.env`,
- builds and starts Friday and its Postgres with `restart: unless-stopped`, so they come back after a reboot,
- adds a daily database backup at 03:30 to `~/friday-backups` (kept for 14 days).

Check it is running:

```bash
cd ~/friday && sudo docker compose logs -f friday      # wait for "Telegram bot @… is listening"
```

**Stop the copy on your laptop** (`docker compose down` there): two copies polling the same bot token conflict.

## 4. Google login on a server

Send `/google` to Friday and open the link on your laptop or phone. The last page (`http://127.0.0.1:8085/…`) won't load, because that address points to your own device, not the server. Copy the whole address from the address bar and send it to Friday in Telegram; it completes the login.

## 5. Your own app over HTTPS (Friday + Job Hunt, replaces Telegram)

To use Friday from the mobile app on your phone anywhere, the server needs a name and HTTPS. This runs the whole stack: Friday, the Job Hunt API, one Postgres and Caddy (which gets a free Let's Encrypt certificate by itself).

1. **A free name:** sign in at <https://www.duckdns.org>, create a subdomain (e.g. `kelvin-friday`) and set its IP to the VM's public IP.
2. **Open ports 80 and 443 in Oracle:** Console → your instance → **Subnet → Default Security List → Add Ingress Rules**: source `0.0.0.0/0`, TCP, destination ports `80,443`. (The script opens them in the VM's own firewall too.)
3. **Put the app code on GitHub** as `kelepin13/friday-app` (private is fine: then clone it on the server yourself into `~/friday-app` before step 4).
4. **On the server:**

   ```bash
   curl -fsSLO https://raw.githubusercontent.com/kelepin13/friday/main/deploy/stack-setup.sh
   less stack-setup.sh
   bash stack-setup.sh          # first run creates ~/friday/deploy/stack/.env with fresh secrets
   nano ~/friday/deploy/stack/.env   # DOMAIN=kelvin-friday.duckdns.org, OWNER_EMAIL=<your email>
   bash stack-setup.sh          # builds and starts everything
   ```

   It stops the Telegram-only setup from step 3 if it is running. Your old memories are in that setup's database; move them with the backup/restore commands below (`-d friday`).
5. **In `~/friday/.env`** set `JOBHUNT_EMAIL` and `JOBHUNT_PASSWORD` to the account you will create in the app (Friday logs in with it to read and update your applications), and `FIREBASE_SERVICE_ACCOUNT` for push ([push-notifications.md](push-notifications.md)). Then `cd ~/friday/deploy/stack && sudo docker compose up -d`.
6. **The app:** on your laptop, `cd friday-app/mobile && flutter run --dart-define=SERVER_URL=https://kelvin-friday.duckdns.org` (or `flutter build apk --release --dart-define=...` and install the APK). Register with `OWNER_EMAIL`; nobody else can sign up.
7. **Turn Telegram off (optional):** empty `TELEGRAM_BOT_TOKEN=` in `~/friday/.env` and `sudo docker compose up -d` in `deploy/stack`.

Check: `https://<your name>.duckdns.org` says "Friday is running.", and `cd ~/friday/deploy/stack && sudo docker compose logs -f friday` shows "App API on port 8080".

Only `/friday/*` and `/api/*` are public; both need your login. The API docs page and the databases are not reachable from outside.

## Everyday

```bash
cd ~/friday
sudo docker compose logs --tail 100 friday     # recent logs
bash deploy/oracle-setup.sh                    # update to the latest version from GitHub
ls ~/friday-backups                            # database backups
```

With the full stack (step 5), run the commands in `~/friday/deploy/stack` instead and update with `bash ~/friday/deploy/stack-setup.sh`. Backups are `friday-*.sql.gz` and `jobhunt-*.sql.gz`.

Restore a backup: `gunzip -c ~/friday-backups/friday-YYYY-MM-DD.sql.gz | sudo docker compose exec -T db psql -U friday -d friday`.

### Move your memories from the laptop (optional)

On the laptop: `docker compose exec -T db pg_dump -U friday -d friday --clean | gzip > friday.sql.gz`, then `scp` the file to the server and restore it as above.
