function getAdminPanelHtml() {
    return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Polar Client // Admin Panel</title>
<style>
:root{
  --bg:#090b10;--bg2:#10131c;--bg3:#161a26;--border:#242a3d;
  --text:#e9edf7;--muted:#8d96ad;--accent:#ff5733;--accent2:#ff9442;
  --ok:#27c97a;--warn:#f5a623;--err:#ff4d5a;
}
*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
body{margin:0;background:radial-gradient(circle at 15% -10%,rgba(255,87,51,.14),transparent 42%),var(--bg);color:var(--text);min-height:100vh}
button,input,select{font:inherit;color:var(--text);background:var(--bg2);border:1px solid var(--border);border-radius:8px;padding:9px 12px;outline:none}
input:focus,select:focus{border-color:var(--accent)}
button{cursor:pointer;font-weight:600;transition:.15s ease}
button.primary{background:linear-gradient(135deg,var(--accent),var(--accent2));border:none;color:#fff}
button.primary:hover{filter:brightness(1.08)}
button.ghost{background:var(--bg3)}
button.ghost:hover{border-color:#3a4361}
button.danger{background:rgba(255,77,90,.14);border-color:rgba(255,77,90,.4);color:#ff8a93}
button.danger:hover{background:rgba(255,77,90,.24)}
button.ok{background:rgba(39,201,122,.14);border-color:rgba(39,201,122,.4);color:#6be6a8}
.hidden{display:none!important}
.wrap{max-width:1320px;margin:0 auto;padding:24px}
.login-box{max-width:410px;margin:10vh auto;background:var(--bg2);border:1px solid var(--border);border-radius:14px;padding:28px;box-shadow:0 24px 60px rgba(0,0,0,.45)}
.brand-bar{height:3px;border-radius:99px;background:linear-gradient(90deg,var(--accent),var(--accent2));margin-bottom:20px}
.login-box h1{margin:0 0 6px;font-size:22px;letter-spacing:.4px}
.login-box p{margin:0 0 20px;color:var(--muted);font-size:13px}
.stack{display:flex;flex-direction:column;gap:12px}
.topbar{display:flex;flex-wrap:wrap;gap:14px;align-items:center;justify-content:space-between;background:var(--bg2);border:1px solid var(--border);border-radius:14px;padding:16px 20px;margin-bottom:18px}
.brand{display:flex;align-items:center;gap:12px}
.dot{width:10px;height:10px;border-radius:50%;background:var(--ok);box-shadow:0 0 12px var(--ok)}
.dot.maint{background:var(--warn);box-shadow:0 0 12px var(--warn)}
.badge{display:inline-flex;align-items:center;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700;background:var(--bg3);border:1px solid var(--border);color:var(--muted)}
.badge.admin{color:#ffb37c;border-color:rgba(255,148,66,.4);background:rgba(255,148,66,.12)}
.badge.vip{color:#7ee6b4;border-color:rgba(39,201,122,.35);background:rgba(39,201,122,.1)}
.badge.banned{color:#ff8a93;border-color:rgba(255,77,90,.4);background:rgba(255,77,90,.12)}
.badge.frozen{color:#7cc4ff;border-color:rgba(78,161,255,.4);background:rgba(78,161,255,.12)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:18px}
.stat{background:var(--bg2);border:1px solid var(--border);border-radius:12px;padding:14px 16px}
.stat .k{font-size:12px;color:var(--muted);margin-bottom:6px}
.stat .v{font-size:24px;font-weight:700}
.tabs{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px}
.tab{padding:9px 16px;border-radius:10px;background:var(--bg2);border:1px solid var(--border);color:var(--muted)}
.tab.active{background:linear-gradient(135deg,rgba(255,87,51,.18),rgba(255,148,66,.14));border-color:var(--accent);color:#fff}
.card{background:var(--bg2);border:1px solid var(--border);border-radius:14px;padding:18px;margin-bottom:16px}
.card h2{margin:0 0 14px;font-size:16px}
.row{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.table-wrap{overflow:auto}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:10px 10px;text-align:left;border-bottom:1px solid var(--border);white-space:nowrap}
th{color:var(--muted);font-weight:600;font-size:12px}
tr:hover td{background:rgba(255,255,255,.02)}
.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
.actions{display:flex;gap:6px;flex-wrap:wrap}
.actions button{padding:5px 9px;font-size:11px;border-radius:6px}
.toast{position:fixed;right:20px;bottom:20px;background:var(--bg3);border:1px solid var(--border);padding:12px 16px;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.45);z-index:999;font-size:13px}
.toast.ok{border-color:var(--ok)}
.toast.err{border-color:var(--err)}
</style>
</head>
<body>
<div id="loginView" class="login-box hidden">
  <div class="brand-bar"></div>
  <h1>POLAR CLIENT // ADMIN</h1>
  <p>Admin lisans anahtari veya master token ile giris yapin.</p>
  <form id="loginForm" class="stack">
    <input id="loginSecret" type="password" placeholder="Admin Key veya Master Token" autocomplete="off" required>
    <button class="primary" type="submit">Panele Giris Yap</button>
    <div id="loginErr" style="color:var(--err);font-size:12px;min-height:16px"></div>
  </form>
</div>

<div id="appView" class="wrap hidden">
  <div class="topbar">
    <div class="brand">
      <div id="statusDot" class="dot"></div>
      <div>
        <div style="font-weight:700;font-size:16px">POLAR CLIENT // ADMIN PANEL</div>
        <div id="metaSub" style="font-size:12px;color:var(--muted)">Yukleniyor...</div>
      </div>
    </div>
    <div class="row">
      <input id="maintReason" placeholder="Bakim sebebi..." style="width:210px">
      <button id="maintBtn" class="ghost">Bakim Modu</button>
      <button id="refreshBtn" class="ghost">Yenile</button>
      <button id="logoutBtn" class="danger">Cikis</button>
    </div>
  </div>

  <div class="stats" id="statsGrid"></div>

  <div class="tabs">
    <button class="tab active" data-tab="keys">Lisans Anahtarlari</button>
    <button class="tab" data-tab="sessions">Aktif Oturumlar</button>
    <button class="tab" data-tab="security">HWID Kara Liste &amp; Loglar</button>
  </div>

  <div id="tab-keys">
    <div class="card">
      <h2>Yeni Lisans Olustur</h2>
      <form id="createForm" class="row">
        <select id="newTier">
          <option value="USER">USER</option>
          <option value="VIP">VIP</option>
          <option value="ADMIN">ADMIN</option>
        </select>
        <input id="newDuration" value="30d" placeholder="Sure (orn: 7d, 30d, lifetime)" style="width:150px">
        <input id="newPrefix" value="POLAR" placeholder="Prefix" style="width:100px">
        <input id="newDiscord" placeholder="Discord ID (opsiyonel)" style="width:180px">
        <input id="newNote" placeholder="Not (opsiyonel)" style="width:180px">
        <button class="primary" type="submit">Olustur</button>
      </form>
    </div>

    <div class="card">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <h2 style="margin:0">Tum Anahtarlar</h2>
        <div class="row">
          <input id="keySearch" placeholder="Key, Discord ID veya not ara..." style="width:240px">
          <select id="tierFilter">
            <option value="">Tum Tierler</option>
            <option value="ADMIN">ADMIN</option>
            <option value="VIP">VIP</option>
            <option value="USER">USER</option>
          </select>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Key</th><th>Tier</th><th>Durum</th><th>Sure</th><th>HWID</th><th>Discord ID</th><th>Kullanim</th><th>Islemler</th>
            </tr>
          </thead>
          <tbody id="keysBody"></tbody>
        </table>
      </div>
    </div>
  </div>

  <div id="tab-sessions" class="hidden">
    <div class="card">
      <h2>Aktif Oyuncu Oturumlari (Son 90 sn)</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Key</th><th>MC Hesap</th><th>Tier</th><th>Discord ID</th><th>Versiyon</th><th>Son Heartbeat</th><th>Islem</th></tr>
          </thead>
          <tbody id="sessionsBody"></tbody>
        </table>
      </div>
    </div>
  </div>

  <div id="tab-security" class="hidden">
    <div class="card">
      <h2>HWID Kara Liste</h2>
      <form id="hwidBanForm" class="row" style="margin-bottom:12px">
        <input id="banHwidInput" placeholder="HWID (HEX)" style="width:320px">
        <input id="banHwidReason" placeholder="Sebep" style="width:220px">
        <button class="danger" type="submit">HWID Banla</button>
      </form>
      <div class="table-wrap">
        <table>
          <thead><tr><th>HWID</th><th>Sebep</th><th>Banlayan</th><th>Tarih</th><th>Islem</th></tr></thead>
          <tbody id="hwidBody"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <h2>Son Audit Loglari</h2>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Tarih</th><th>Aksiyon</th><th>Actor</th><th>Hedef</th><th>Detay</th></tr></thead>
          <tbody id="logsBody"></tbody>
        </table>
      </div>
    </div>
  </div>
</div>

<div id="toast" class="toast hidden"></div>

<script>
const $ = (id) => document.getElementById(id);
let state = { licenses: [], sessions: [], blacklist: [], logs: [], stats: {}, maintenance: false, maintenanceReason: '' };
let currentTab = 'keys';

function showToast(msg, ok = true) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast ' + (ok ? 'ok' : 'err');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'className') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v);
  }
  for (const ch of children) node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
  return node;
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {}),
    method: opts.method || 'GET',
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({ ok: false, message: 'Sunucu yaniti okunamadi.' }));
  if (res.status === 401) {
    showLogin();
    throw new Error(data.message || 'Oturum gerekli.');
  }
  if (!res.ok || !data.ok) throw new Error(data.message || 'Islem basarisiz.');
  return data;
}

function showLogin(msg = '') {
  $('appView').classList.add('hidden');
  $('loginView').classList.remove('hidden');
  $('loginErr').textContent = msg;
}

function showApp() {
  $('loginView').classList.add('hidden');
  $('appView').classList.remove('hidden');
}

function fmtDate(ms) {
  if (!ms) return '-';
  return new Date(Number(ms)).toLocaleString('tr-TR');
}

function fmtExpiry(r) {
  if (r.frozen) return 'Dondurulmus';
  if (r.expiresAt === null || r.expiresAt === undefined) return 'Lifetime';
  const diff = r.expiresAt - Date.now();
  if (diff <= 0) return 'Doldu';
  const days = Math.floor(diff / 86400000);
  const hrs = Math.floor((diff % 86400000) / 3600000);
  return days > 0 ? (days + 'g ' + hrs + 's') : (Math.max(1, hrs) + ' saat');
}

async function loadAll() {
  const data = await api('/api/admin/overview');
  state = data;
  showApp();
  renderAll();
}

function renderAll() {
  const s = state.stats || {};
  const maint = Boolean(state.maintenance);
  $('statusDot').className = 'dot' + (maint ? ' maint' : '');
  $('maintBtn').textContent = maint ? 'Bakimi Kapat' : 'Bakimi Ac';
  $('maintBtn').className = maint ? 'ok' : 'ghost';
  $('maintReason').value = state.maintenanceReason || '';
  $('metaSub').textContent = 'DB: ' + (state.storageMode || '-') + '  |  Online: ' + (state.sessions || []).length + '  |  Bakim: ' + (maint ? 'ACIK' : 'KAPALI');

  const cards = [
    ['Toplam Key', s.total || 0],
    ['Aktif Key', s.active || 0],
    ['Online Oturum', (state.sessions || []).length],
    ['Dondurulmus', s.frozen || 0],
    ['Banli Key', s.banned || 0],
    ['Kara Liste HWID', s.blacklistedHwids || 0]
  ];
  const grid = $('statsGrid');
  grid.innerHTML = '';
  for (const [k, v] of cards) {
    grid.appendChild(el('div', { className: 'stat' }, [
      el('div', { className: 'k', text: k }),
      el('div', { className: 'v', text: String(v) })
    ]));
  }

  renderKeys();
  renderSessions();
  renderSecurity();
}

function renderKeys() {
  const q = $('keySearch').value.trim().toLowerCase();
  const tf = $('tierFilter').value.trim().toUpperCase();
  const body = $('keysBody');
  body.innerHTML = '';
  const list = (state.licenses || []).filter((r) => {
    if (tf && String(r.tier || '').toUpperCase() !== tf) return false;
    if (!q) return true;
    return [r.key, r.discordId || '', r.note || '', r.hwid || ''].some((x) => String(x).toLowerCase().includes(q));
  });

  for (const r of list) {
    const tierUp = String(r.tier || 'USER').toUpperCase();
    const tierBadge = el('span', { className: 'badge ' + (tierUp === 'ADMIN' ? 'admin' : 'vip'), text: tierUp });
    let statusText = 'AKTIF', statusCls = 'vip';
    if (r.banned) { statusText = 'BANLI'; statusCls = 'banned'; }
    else if (r.frozen) { statusText = 'DONUK'; statusCls = 'frozen'; }
    else if (r.expiresAt !== null && Date.now() > r.expiresAt) { statusText = 'SURESI DOLDU'; statusCls = 'banned'; }

    const keyBtn = el('button', {
      className: 'ghost mono',
      text: r.key,
      title: 'Kopyala',
      onClick: () => { navigator.clipboard && navigator.clipboard.writeText(r.key); showToast('Key kopyalandi: ' + r.key); }
    });

    const act = el('div', { className: 'actions' }, [
      el('button', { className: 'ghost', text: '+Sure', onClick: () => actionAddTime(r.key) }),
      el('button', { className: 'ghost', text: 'HWID Sifirla', onClick: () => runAction('/api/admin/license/reset-hwid', { key: r.key }, 'HWID sifirlandi.') }),
      el('button', { className: 'ghost', text: r.frozen ? 'Coz' : 'Dondur', onClick: () => runAction('/api/admin/license/freeze', { key: r.key, frozen: !r.frozen }, r.frozen ? 'Cozuldu.' : 'Donduruldu.') }),
      el('button', { className: r.banned ? 'ok' : 'danger', text: r.banned ? 'Ban Kaldir' : 'Banla', onClick: () => actionBan(r) }),
      el('button', { className: 'danger', text: 'Sil', onClick: () => { if (confirm(r.key + ' silinsin mi?')) runAction('/api/admin/license/delete', { key: r.key }, 'Silindi.'); } })
    ]);

    body.appendChild(el('tr', {}, [
      el('td', {}, [keyBtn]),
      el('td', {}, [tierBadge]),
      el('td', {}, [el('span', { className: 'badge ' + statusCls, text: statusText })]),
      el('td', { text: fmtExpiry(r) }),
      el('td', { className: 'mono', text: r.hwid ? (r.hwid.slice(0, 14) + '...') : 'Bos' }),
      el('td', { className: 'mono', text: r.discordId || '-' }),
      el('td', { text: String(r.useCount || 0) }),
      el('td', {}, [act])
    ]));
  }
}

function renderSessions() {
  const body = $('sessionsBody');
  body.innerHTML = '';
  for (const s of (state.sessions || [])) {
    const kickBtn = el('button', {
      className: 'danger',
      text: 'Kick',
      onClick: () => {
        const reason = prompt('Kick sebebi (opsiyonel):', 'Yonetici tarafindan kapatildi.');
        if (reason !== null) runAction('/api/admin/sessions/kick', { key: s.license_key, reason }, 'Kick komutu yollandi.');
      }
    });
    body.appendChild(el('tr', {}, [
      el('td', { className: 'mono', text: s.license_key || '-' }),
      el('td', { text: s.mc_name || '-' }),
      el('td', { text: s.tier || '-' }),
      el('td', { className: 'mono', text: s.discord_id || '-' }),
      el('td', { text: s.client_version || '-' }),
      el('td', { text: fmtDate(s.last_heartbeat) }),
      el('td', {}, [kickBtn])
    ]));
  }
}

function renderSecurity() {
  const hb = $('hwidBody');
  hb.innerHTML = '';
  for (const b of (state.blacklist || [])) {
    hb.appendChild(el('tr', {}, [
      el('td', { className: 'mono', text: b.hwid }),
      el('td', { text: b.reason || '-' }),
      el('td', { text: b.banned_by || '-' }),
      el('td', { text: fmtDate(b.created_at) }),
      el('td', {}, [el('button', { className: 'ok', text: 'Kaldir', onClick: () => runAction('/api/admin/hwid/unban', { hwid: b.hwid }, 'HWID bani kaldirildi.') })])
    ]));
  }

  const lb = $('logsBody');
  lb.innerHTML = '';
  for (const l of (state.logs || [])) {
    lb.appendChild(el('tr', {}, [
      el('td', { text: fmtDate(l.created_at) }),
      el('td', { className: 'mono', text: l.action || '-' }),
      el('td', { text: l.actor || '-' }),
      el('td', { className: 'mono', text: l.target || '-' }),
      el('td', { text: l.details || '-' })
    ]));
  }
}

async function runAction(url, body, okMsg) {
  try {
    await api(url, { method: 'POST', body });
    showToast(okMsg || 'Tamam.');
    await loadAll();
  } catch (e) {
    showToast(e.message, false);
  }
}

function actionAddTime(key) {
  const duration = prompt('Eklenecek sure (orn: 7d, 30d, 12h, lifetime):', '7d');
  if (!duration) return;
  runAction('/api/admin/license/add-time', { key, duration }, 'Sure guncellendi.');
}

function actionBan(r) {
  if (r.banned) {
    runAction('/api/admin/license/ban', { key: r.key, banned: false }, 'Ban kaldirildi.');
    return;
  }
  const reason = prompt('Ban sebebi:', 'Kural ihlali');
  if (reason === null) return;
  runAction('/api/admin/license/ban', { key: r.key, banned: true, reason }, 'Key banlandi.');
}

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    currentTab = btn.dataset.tab;
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
    ['keys', 'sessions', 'security'].forEach((t) => $('tab-' + t).classList.toggle('hidden', t !== currentTab));
  });
});

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginErr').textContent = '';
  try {
    await api('/api/admin/login', { method: 'POST', body: { secret: $('loginSecret').value } });
    $('loginSecret').value = '';
    await loadAll();
  } catch (err) {
    $('loginErr').textContent = err.message;
  }
});

$('logoutBtn').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

$('refreshBtn').addEventListener('click', () => loadAll().catch((e) => showToast(e.message, false)));

$('maintBtn').addEventListener('click', () => {
  const next = !state.maintenance;
  runAction('/api/admin/maintenance', { enabled: next, reason: $('maintReason').value }, next ? 'Bakim modu acildi.' : 'Bakim modu kapatildi.');
});

$('createForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/admin/license/create', {
      method: 'POST',
      body: {
        tier: $('newTier').value,
        duration: $('newDuration').value,
        prefix: $('newPrefix').value,
        discordId: $('newDiscord').value,
        note: $('newNote').value
      }
    });
    if (navigator.clipboard && res.license && res.license.key) {
      navigator.clipboard.writeText(res.license.key).catch(() => {});
    }
    showToast('Olusturuldu: ' + (res.license ? res.license.key : 'OK'));
    $('newNote').value = '';
    await loadAll();
  } catch (err) {
    showToast(err.message, false);
  }
});

$('hwidBanForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const hwid = $('banHwidInput').value.trim();
  if (!hwid) return showToast('HWID girin.', false);
  runAction('/api/admin/hwid/ban', { hwid, reason: $('banHwidReason').value }, 'HWID kara listeye eklendi.');
  $('banHwidInput').value = '';
  $('banHwidReason').value = '';
});

$('keySearch').addEventListener('input', renderKeys);
$('tierFilter').addEventListener('change', renderKeys);

loadAll().catch(() => showLogin());
</script>
</body>
</html>`;
}

module.exports = { getAdminPanelHtml };
