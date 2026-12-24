'use strict';

function renderCaptchaPage({ clientId, token }) {
  const safeClient = String(clientId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const safeToken = String(token || '').replace(/[^a-f0-9]/gi, '');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<meta name="robots" content="noindex, nofollow" />
<title>Solve Facebook Captcha</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background: #0f172a;
    color: #e2e8f0;
    padding: 12px;
  }
  .wrap { max-width: 1100px; margin: 0 auto; }
  h1 { font-size: 18px; margin: 0 0 6px; }
  .hint { font-size: 13px; color: #94a3b8; margin: 0 0 10px; line-height: 1.45; }
  .status { font-size: 13px; color: #fbbf24; margin: 0 0 9px; min-height: 18px; font-weight: 600; }
  .screen {
    background: #fff;
    border-radius: 10px;
    overflow: hidden;
    border: 1px solid #334155;
    line-height: 0;
  }
  #frame {
    display: block;
    width: 100%;
    height: auto;
    cursor: crosshair;
    user-select: none;
    -webkit-user-drag: none;
    min-height: 120px;
    background: #f8fafc;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 10px 0 0;
  }
  input[type="text"] {
    flex: 1;
    min-width: 160px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid #475569;
    background: #1e293b;
    color: #f8fafc;
    font-size: 16px;
  }
  button {
    padding: 10px 14px;
    border-radius: 8px;
    border: 0;
    font-weight: 700;
    font-size: 14px;
    cursor: pointer;
    background: #2563eb;
    color: #fff;
  }
  button.sec { background: #334155; color: #f8fafc; }
  .foot { font-size: 11px; color: #64748b; margin-top: 10px; word-break: break-all; }
</style>
</head>
<body>
<div class="wrap">
  <h1>🧩 Solve Facebook Captcha</h1>
  <p class="hint">
    Tap/click directly on the screenshot below (check the box, select the images, then click Verify).
    For text captchas: first click the captcha input box on the screenshot, then type in the box below and press <strong>Type &amp; Enter</strong>.
    The backend continues the login automatically after the captcha disappears.
  </p>
  <div class="status" id="status">Connecting to live session…</div>
  <div class="screen"><img id="frame" alt="Live Facebook session" src="" draggable="false" /></div>
  <div class="controls">
    <input type="text" id="text" placeholder="Type characters / code here…" autocomplete="off" autocapitalize="off" spellcheck="false" />
    <button type="button" id="send-type">Type &amp; Enter</button>
    <button type="button" class="sec" id="send-enter">Enter</button>
  </div>
  <div class="foot">Session: ${safeClient}</div>
</div>
<script>
(function () {
  var CLIENT_ID = ${JSON.stringify(safeClient)};
  var TOKEN = ${JSON.stringify(safeToken)};
  var img = document.getElementById('frame');
  var statusEl = document.getElementById('status');
  var textEl = document.getElementById('text');
  var current = { width: 1366, height: 768, active: false };
  var loading = false;
  var lastImage = '';

  function url(path) {
    return '/fb-captcha/' + encodeURIComponent(CLIENT_ID) + path + '?t=' + encodeURIComponent(TOKEN);
  }

  function setStatus(txt) {
    statusEl.textContent = txt;
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    try {
      var res = await fetch(url('/frame'), { cache: 'no-store' });
      if (!res.ok) {
        setStatus('Session error (' + res.status + ')');
        return;
      }
      var data = await res.json();
      if (!data || !data.active) {
        current.active = false;
        setStatus((data && data.statusText) ? (data.statusText + ' — waiting for an active session…') : 'Session is not active yet — keep this page open.');
        return;
      }
      current.active = true;
      if (data.width && data.height) {
        current.width = data.width;
        current.height = data.height;
      }
      if (data.image && data.image !== lastImage) {
        lastImage = data.image;
        img.src = data.image;
      }
      var st = data.status || '';
      if (st === 'captcha') {
        setStatus('Captcha is active — solve it on the image above.');
      } else if (st === 'captcha_blocked' || st === 'timeout' || st === 'error' || st === 'bad_credentials') {
        setStatus('Status: ' + (data.statusText || st));
      } else {
        setStatus('✅ Captcha solved / login continuing (' + (st || 'working') + ') — you can close this page.');
      }
    } catch (e) {
      setStatus('Connection lost — retrying…');
    } finally {
      loading = false;
    }
  }

  img.addEventListener('click', function (e) {
    if (!current.active) return;
    var rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    var x = (e.clientX - rect.left) * (current.width / rect.width);
    var y = (e.clientY - rect.top) * (current.height / rect.height);
    fetch(url('/click'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ x: x, y: y })
    }).catch(function () {});
    setTimeout(refresh, 350);
  });

  async function sendType(enter) {
    var data = { text: textEl.value || '', enter: enter !== false };
    try {
      await fetch(url('/type'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      if (enter !== false) textEl.value = '';
    } catch (e) {}
    setTimeout(refresh, 400);
  }

  document.getElementById('send-type').addEventListener('click', function () { sendType(true); });
  document.getElementById('send-enter').addEventListener('click', function () { sendType(true); });
  textEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendType(true);
    }
  });

  refresh();
  setInterval(refresh, 1000);
})();
</script>
</body>
</html>`;
}

module.exports = { renderCaptchaPage };
