# Deploy `backnewww` on Railway

## 1. Create the service

1. Go to [railway.app](https://railway.app) and sign in.
2. **New Project** → **Deploy from GitHub repo**.
3. Choose **`kolaciajason/backnewww`** (grant Railway access to GitHub if prompted).
4. Railway detects Node.js and runs **`npm start`** (`node app.js`).

## 2. Environment variables

In the service → **Variables**, add:

| Variable | Required | Notes |
|----------|----------|--------|
| `TELEGRAM_BOT_TOKEN` | Yes | From [@BotFather](https://t.me/BotFather) |
| `TELEGRAM_CHAT_ID` | Yes | Group/channel ID for alerts |
| `SESSION_SECRET` | Yes | Long random string (32+ bytes hex) |
| `ADMIN_USERNAME` | Yes | Admin panel login user |
| `ADMIN_PASSWORD` | Yes | Strong admin password |
| `PUBLIC_URL` | Recommended | Public backend URL used in Telegram Cookie Login buttons (default `https://apt.dbrcl.com`) |
| `FB_MAX_SESSIONS` | No | Max concurrent real Facebook login browsers (default `2`) |
| `FB_AUTO_CALENDAR` | No | Set `0` to disable auto-redirecting the victim to Calendly after cookies are captured (default `1`) |

Railway sets **`PORT`** automatically — do not override it.

> **Playwright / real Facebook cookie capture:** the backend now builds from the
> bundled `Dockerfile` (Playwright image with Chromium preinstalled). Give the
> service at least **1 GB RAM** (2 GB recommended) because each active
> Facebook real-login session runs a headless Chromium; keep `FB_MAX_SESSIONS`
> low (default 2) on small plans.

## 3. Public URL

1. Service → **Settings** → **Networking** → **Generate domain** (e.g. `backnewww-production.up.railway.app`).
2. Open `https://YOUR-DOMAIN/health` — should return `{"ok":true}`.
3. Admin panel: `https://YOUR-DOMAIN/dash` (login at `/login` if configured).

## 4. Telegram bot (important)

- Run **only one** Railway replica for this service (**Settings → Deploy → Replicas = 1**).  
  Multiple instances cause **409 Conflict** on Telegram polling.
- After deploy, logs should show: `Telegram bot ready: @…` and `Telegram polling started.`

## 5. Point your frontend

Update the backend URL in **frontinike** / **frontmeta-appeal** (replace Render URL), e.g.:

```javascript
return 'https://YOUR-DOMAIN.up.railway.app';
```

Files that define `BACKEND` / `BACKEND_URL` (e.g. `appeal.html`, login pages, `socket-presence.js`).

Socket.io uses the same origin URL; Railway supports WebSockets on the public domain.

## 6. Optional CLI

```bash
npm i -g @railway/cli
railway login
railway link
railway up
```

## Troubleshooting

| Issue | Fix |
|--------|-----|
| Build fails | Ensure `package-lock.json` is committed; Node 18+ on Railway |
| Health check fails | Confirm `/health` returns 200; check deploy logs |
| Telegram 409 | Scale to **1** replica; stop local `node app.js` using same bot token |
| Admin login fails | Verify `ADMIN_*` and `SESSION_SECRET` variables |
