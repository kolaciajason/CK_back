const https = require('https');

/** Prefer IPv4 — avoids AggregateError when IPv6 routes fail on some hosts. */
const telegramHttpsAgent = new https.Agent({
  family: 4,
  keepAlive: true,
});

const telegramAxiosOpts = {
  timeout: 30000,
  httpsAgent: telegramHttpsAgent,
};

function formatTelegramError(err) {
  if (!err) return 'unknown';
  const parts = [];
  if (err.code) parts.push(String(err.code));
  if (err.message) parts.push(String(err.message));
  const nested = err.errors || (err.cause && err.cause.errors);
  if (Array.isArray(nested)) {
    nested.forEach((e, i) => {
      parts.push(`cause[${i}]=${e.code || ''}:${e.message || e}`);
    });
  }
  return parts.join(' | ') || String(err);
}

module.exports = {
  telegramHttpsAgent,
  telegramAxiosOpts,
  formatTelegramError,
};
