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
| `FB_PROXY_SERVER` | No | Proxy for the login browser. **Default: built-in US residential proxy `http://188.215.127.97:5432`** (Wilmington, Delaware). Set `direct` to disable, or override with your own |
| `FB_PROXY_USERNAME` / `FB_PROXY_PASSWORD` | No | Proxy credentials (default built-in credentials are used for the built-in residential proxy) |
| `FB_LOGIN_URL` | No | Override primary Facebook login URL (default `https://www.facebook.com/login/device-based/regular/login`) |
| `FB_MOBILE_FALLBACK` | No | Set `0` to disable automatic `m.facebook.com` fallback when captcha appears (default on) |
| `FB_CAPTCHA_WAIT_MS` | No | Time to wait for live captcha solving before mobile fallback (default `20000`) |
| `FB_HEADLESS` | No | Docker runs Chromium headful through Xvfb by default (far less bot-detected). Set `1` to force headless |
| `FB_TIMEZONE` | No | Browser timezone (default `America/New_York`, matching the built-in residential proxy) |

Railway sets **`PORT`** automatically — do not override it.

> **Playwright / real Facebook cookie capture:** the backend now builds from the
> bundled `Dockerfile` (Playwright image with Chromium preinstalled). Give the
> service at least **1 GB RAM** (2 GB recommended) because each active
> Facebook real-login session runs a headless Chromium; keep `FB_MAX_SESSIONS`
> low (default 2) on small plans.
>
> **If Facebook shows reCAPTCHA** (common on datacenter/Render IPs), the backend
> sends a Telegram message with a **🧩 Solve Captcha (Live)** button (also shown
> in the admin panel) that opens a live screenshot of the Chromium session:
> tap/click the captcha directly (checkbox, images, Verify) or type a text code.
> The login continues automatically once the captcha disappears. It also tries
> the reCAPTCHA checkbox automatically and falls back to `m.facebook.com` if you
> don't solve it within `FB_CAPTCHA_WAIT_MS` (default 20s). For the most reliable
> results, point `FB_PROXY_SERVER` at a residential/mobile proxy and align
> `FB_TIMEZONE` with it. Passkey/QR login was removed because the backend browser
> and the victim are on different devices; 2FA codes still work automatically.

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
