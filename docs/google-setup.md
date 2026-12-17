# Connect Google Calendar and Gmail

About 10 minutes, free, done once. You create your own Google "OAuth client", so your data only ever goes between Google and your own Friday.

## 1. Create a Google Cloud project

1. Open <https://console.cloud.google.com> and sign in with the Google account whose calendar and Gmail Friday should use.
2. Top bar → project picker → **New project**. Name: `Friday`. Create, then make sure it is selected.

## 2. Turn on the two APIs

1. Menu → **APIs & Services → Library**.
2. Search **Google Calendar API** → **Enable**.
3. Back to the Library, search **Gmail API** → **Enable**.

## 3. Consent screen

1. Menu → **Google Auth Platform** (older consoles: **OAuth consent screen**) → **Get started**.
2. App name `Friday`, support email: yours → Next.
3. Audience: **External** → Next. Contact email: yours → Next → agree → **Create**.
4. Open **Audience** and click **Publish app** → Confirm.
   While an app is in "Testing", Google expires its login after 7 days. A published personal app keeps working; you will only see an "unverified app" warning when you log in, which is expected for your own app.

## 4. Create the client

1. **Clients** → **Create client**.
2. Application type: **Desktop app**. Name: `Friday` → **Create**.
3. Copy the **Client ID** and **Client secret**. Keep the secret private: don't paste it into chats, screenshots or Git.

## 5. Put the values in `.env`

Open `.env` in the Friday folder and fill in:

```
GOOGLE_CLIENT_ID=<your client id>.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=<your client secret>
```

`FRIDAY_SECRET` must also be set (a long random string that encrypts the Google token in the database). Generate one with:

```bash
openssl rand -hex 32                                              # macOS / Linux
[guid]::NewGuid().ToString() + [guid]::NewGuid().ToString()       # Windows PowerShell
```

Keep `FRIDAY_SECRET` the same afterwards: changing it means connecting Google again.

## 6. Connect

```bash
docker compose up -d
```

1. Send `/google` to Friday on Telegram.
2. Open the link **in a browser on the computer that runs Friday**.
3. Pick your account → "Google hasn't verified this app" → **Advanced** → **Go to Friday (unsafe)**. (It is your own app.)
4. Tick **all** boxes: calendar events and Gmail read access → Continue.
5. The page says **Google connected** and Friday confirms in Telegram.

**Friday runs on a server or you opened the link on your phone?** The last page fails to load (`http://127.0.0.1:8085/…`). That's fine: copy the whole address from the address bar and send it to Friday in Telegram. It finishes the login from that.

## Check it

- "What's on my calendar today?"
- "Any emails about my job applications?"
- "Put a 30-minute call with Catherine on Monday at 11:30 Sydney time, with a Meet link" → Friday shows the time in Jakarta time and asks "yes / no" first.

## Troubleshooting

| Problem | Fix |
|---|---|
| `Error 400: redirect_uri_mismatch` | The client must be type **Desktop app**, not Web application |
| `access_denied` | You unticked a box or the account isn't allowed. Send `/google` again and tick everything |
| Friday says it can only read the calendar | You connected before calendar events existed: `/google_disconnect`, then `/google` |
| Logged out after 7 days | The app is still in "Testing": publish it (step 3.4), then `/google` again |
| `FRIDAY_SECRET must be at least 16 random characters` | Set it as in step 5 and restart |
