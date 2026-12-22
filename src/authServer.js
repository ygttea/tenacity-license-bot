const crypto = require('crypto');
const { Readable } = require('stream');
const express = require('express');
const storage = require('./storage');
const { getAdminPanelHtml } = require('./adminPanel');

function signDownloadTicket(key, discordId, expMs, secret) {
    const k = storage.normalizeKey(key);
    const d = String(discordId || '').trim();
    const payload = `DL|${k}|${d}|${expMs}`;
    const sig = crypto.createHmac('sha256', secret || 'fallback').update(payload, 'utf8').digest('hex');
    return `${expMs}.${sig}`;
}

function verifyDownloadTicket(key, discordId, ticket, secret) {
    if (!ticket || typeof ticket !== 'string') return false;
    const dot = ticket.indexOf('.');
    if (dot <= 0) return false;
    const expStr = ticket.slice(0, dot);
    const gotHex = ticket.slice(dot + 1);
    const expMs = Number(expStr);
    if (!Number.isFinite(expMs) || Date.now() > expMs) return false;
    const expected = signDownloadTicket(key, discordId, expMs, secret);
    const expHex = expected.slice(expected.indexOf('.') + 1);
    if (gotHex.length !== expHex.length) return false;
    return crypto.timingSafeEqual(Buffer.from(gotHex, 'utf8'), Buffer.from(expHex, 'utf8'));
}

function signVerificationResponse(fields, secret) {
    if (!secret) return '';
    const payload = [
        fields.ok ? '1' : '0',
        fields.key || '',
        fields.hwid || '',
        fields.tier || '',
        fields.expiresAt !== null && fields.expiresAt !== undefined ? String(fields.expiresAt) : 'LIFETIME',
        fields.discordId || '',
        fields.nonce || '',
        String(fields.timestamp || 0)
    ].join('|');
    return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

function getClientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (fwd) {
        return String(fwd).split(',')[0].trim();
    }
    return req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : '';
}

function createAuthApp(options = {}) {
    const app = express();
    app.use(express.json({ limit: '16kb' }));

    const getSecret = () => (options.secret !== undefined
        ? options.secret
        : (process.env.RESPONSE_SIGNING_SECRET || '').trim());

    let cachedAssetUrl = '';
    let cachedAssetAt = 0;

    const resolveLatestReleaseAsset = async (assetApiUrl, ghToken) => {
        const match = assetApiUrl.match(/https:\/\/api\.github\.com\/repos\/([^/]+)\/([^/]+)\//i);
        const owner = match ? match[1] : 'ygttea';
        const repo = match ? match[2] : 'hotclient-vault';
        const tag = (process.env.PAYLOAD_RELEASE_TAG || 'vault-v5.1').trim();
        const relUrl = `https://api.github.com/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`;
        const relResp = await fetch(relUrl, {
            headers: {
                'Authorization': `token ${ghToken}`,
                'Accept': 'application/vnd.github+json',
                'User-Agent': 'hotclient-license-server'
            }
        });
        if (!relResp.ok) return '';
        const relJson = await relResp.json();
        const assets = Array.isArray(relJson.assets) ? relJson.assets : [];
        const target = assets.find((a) => a && a.name === 'HotClient-payload.zip') || assets[0];
        return target && target.url ? String(target.url) : '';
    };

    const fetchGithubAssetStream = async (url, ghToken) => {
        const first = await fetch(url, {
            redirect: 'manual',
            headers: {
                'Authorization': `token ${ghToken}`,
                'Accept': 'application/octet-stream',
                'User-Agent': 'hotclient-license-server'
            }
        });
        if (first.status >= 300 && first.status < 400) {
            const loc = first.headers.get('location');
            if (!loc) return first;
            return fetch(loc, {
                headers: {
                    'User-Agent': 'hotclient-license-server'
                }
            });
        }
        return first;
    };

    const notifyEvent = (ev) => {
        if (typeof options.onAuthEvent === 'function') {
            Promise.resolve(options.onAuthEvent(ev)).catch(() => {});
        }
    };

    app.get('/', (_req, res) => {
        res.json({
            ok: true,
            service: 'hotclient-license-server',
            db: storage.getStorageMode(),
            uptimeSec: Math.floor(process.uptime())
        });
    });

    app.get('/api/health', (_req, res) => {
        res.json({
            ok: true,
            service: 'hotclient-license-server',
            db: storage.getStorageMode(),
            timestamp: Date.now()
        });
    });

    app.post('/api/precheck', async (req, res) => {
        try {
            const key = storage.normalizeKey(req.body && req.body.key);
            const reqDiscordId = String((req.body && req.body.discordId) || '').trim();
            if (!key || key.length < 6) {
                return res.status(400).json({ ok: false, code: 'INVALID_FORMAT', message: 'Gecerli bir lisans anahtari gir.' });
            }
            const record = await storage.getLicense(key);
            if (!record) {
                return res.status(403).json({ ok: false, code: 'INVALID_KEY', message: 'Lisans anahtari bulunamadi.' });
            }
            const maint = await storage.getSetting('maintenance_mode', '0');
            if (maint === '1') {
                const tierLow = String(record.tier || '').toLowerCase();
                if (tierLow !== 'admin' && tierLow !== 'staff' && tierLow !== 'owner') {
                    const reason = await storage.getSetting('maintenance_reason', 'Bakim calismasi devam ediyor.');
                    return res.status(503).json({ ok: false, code: 'MAINTENANCE', message: 'Bakim Modu: ' + reason });
                }
            }
            if (record.banned) {
                return res.status(403).json({ ok: false, code: 'BANNED', message: record.banReason || 'Bu anahtar banlanmistir.' });
            }
            if (record.frozen) {
                return res.status(403).json({ ok: false, code: 'FROZEN', message: 'Bu lisans gecici olarak dondurulmustur.' });
            }
            if (record.expiresAt !== null && Date.now() > record.expiresAt) {
                return res.status(403).json({ ok: false, code: 'EXPIRED', message: 'Lisans sureniz dolmustur.' });
            }
            if (record.discordId && reqDiscordId !== record.discordId) {
                return res.status(403).json({
                    ok: false,
                    code: 'DISCORD_MISMATCH',
                    message: 'Keyinize kayitli Discord hesabina giris yapiniz!'
                });
            }
            const downloadTicket = signDownloadTicket(record.key, record.discordId || '', Date.now() + 180000, getSecret());
            return res.json({
                ok: true,
                code: 'OK',
                tier: record.tier,
                discordId: record.discordId || '',
                downloadTicket
            });
        } catch (err) {
            return res.status(500).json({ ok: false, code: 'SERVER_ERROR', message: 'Sunucu hatasi.' });
        }
    });

    app.post('/api/payload', async (req, res) => {
        try {
            const key = storage.normalizeKey(req.body && req.body.key);
            const ticket = String((req.body && req.body.ticket) || '');
            const reqDiscordId = String((req.body && req.body.discordId) || '').trim();
            if (!key || !ticket) {
                return res.status(403).json({ ok: false, code: 'FORBIDDEN', message: 'Lisans anahtari gerekli.' });
            }
            const record = await storage.getLicense(key);
            if (!record || record.banned || record.frozen || (record.expiresAt !== null && Date.now() > record.expiresAt)) {
                return res.status(403).json({ ok: false, code: 'INVALID_KEY', message: 'Lisans gecersiz veya suresi dolmus.' });
            }
            const maint = await storage.getSetting('maintenance_mode', '0');
            if (maint === '1') {
                const tierLow = String(record.tier || '').toLowerCase();
                if (tierLow !== 'admin' && tierLow !== 'staff' && tierLow !== 'owner') {
                    return res.status(503).json({ ok: false, code: 'MAINTENANCE', message: 'Bakim modu aktif.' });
                }
            }
            if (record.discordId && reqDiscordId !== record.discordId) {
                return res.status(403).json({ ok: false, code: 'DISCORD_MISMATCH', message: 'Keyinize kayitli Discord hesabina giris yapiniz!' });
            }
            if (!verifyDownloadTicket(record.key, record.discordId || '', ticket, getSecret())) {
                return res.status(403).json({ ok: false, code: 'INVALID_TICKET', message: 'Indirme bileti gecersiz veya suresi doldu.' });
            }

            const envAssetUrl = (process.env.PAYLOAD_ASSET_API_URL || '').trim();
            const ghToken = (process.env.GITHUB_PAYLOAD_TOKEN || '').trim();
            if (!envAssetUrl || !ghToken) {
                return res.status(503).json({ ok: false, code: 'NO_PAYLOAD_CONFIG', message: 'Sunucu paket ayari eksik.' });
            }

            let targetUrl = (cachedAssetUrl && (Date.now() - cachedAssetAt) < 120000) ? cachedAssetUrl : envAssetUrl;
            let ghResp = await fetchGithubAssetStream(targetUrl, ghToken);
            if (!ghResp.ok) {
                const resolved = await resolveLatestReleaseAsset(envAssetUrl, ghToken);
                if (resolved && resolved !== targetUrl) {
                    cachedAssetUrl = resolved;
                    cachedAssetAt = Date.now();
                    ghResp = await fetchGithubAssetStream(resolved, ghToken);
                }
            } else if (!cachedAssetUrl) {
                cachedAssetUrl = targetUrl;
                cachedAssetAt = Date.now();
            }

            if (!ghResp.ok || !ghResp.body) {
                console.error(`[AuthServer] /api/payload upstream status=${ghResp.status} url=${targetUrl}`);
                return res.status(502).json({ ok: false, code: 'UPSTREAM_ERROR', message: 'Paket cekilemedi.' });
            }

            res.status(200);
            res.setHeader('Content-Type', 'application/zip');
            res.setHeader('Content-Disposition', 'attachment; filename="HotClient-payload.zip"');
            const clen = ghResp.headers.get('content-length');
            if (clen) res.setHeader('Content-Length', clen);

            const stream = Readable.fromWeb(ghResp.body);
            stream.on('error', (streamErr) => {
                console.error('[AuthServer] /api/payload stream hata:', streamErr);
                if (!res.destroyed) res.destroy(streamErr);
            });
            req.on('close', () => {
                if (!stream.destroyed) stream.destroy();
            });
            stream.pipe(res);
        } catch (err) {
            console.error('[AuthServer] /api/payload hata:', err);
            if (!res.headersSent) {
                return res.status(500).json({ ok: false, code: 'SERVER_ERROR', message: 'Indirme hatasi.' });
            }
        }
    });

    app.post('/api/verify', async (req, res) => {
        try {
            const rawKey = req.body && req.body.key;
            const rawHwid = req.body && req.body.hwid;
            const nonce = String((req.body && req.body.nonce) || '');
            const key = storage.normalizeKey(rawKey);
            const hwid = storage.normalizeHwid(rawHwid);
            const ip = getClientIp(req);

            if (!key || key.length < 6) {
                return res.status(400).json({
                    ok: false,
                    code: 'INVALID_FORMAT',
                    message: 'Gecerli bir lisans anahtari gir.'
                });
            }
            if (!hwid || !/^[0-9A-F]{16,128}$/.test(hwid)) {
                return res.status(400).json({
                    ok: false,
                    code: 'INVALID_HWID',
                    message: 'Gecersiz donanim kimligi (HWID).'
                });
            }

            // 1) Hardware blacklist check before key lookup
            const hwidBan = await storage.getHwidBan(hwid);
            if (hwidBan) {
                await storage.appendAuditLog('AUTH_BLACKLIST_BLOCK', 'client', key, `hwid=${hwid.slice(0, 12)}`);
                notifyEvent({ type: 'BLACKLIST', key, hwid, reason: hwidBan.reason });
                return res.status(403).json({
                    ok: false,
                    code: 'HWID_BLACKLISTED',
                    message: 'Bu bilgisayar kara listede: ' + (hwidBan.reason || 'Yasakli cihaz')
                });
            }

            const record = await storage.getLicense(key);
            if (!record) {
                notifyEvent({ type: 'INVALID_KEY', key, hwid });
                return res.status(403).json({
                    ok: false,
                    code: 'INVALID_KEY',
                    message: 'Lisans anahtari bulunamadi.'
                });
            }

            // 2) Maintenance mode check (Admin / Staff bypass allowed)
            const maint = await storage.getSetting('maintenance_mode', '0');
            if (maint === '1') {
                const tierLow = String(record.tier || '').toLowerCase();
                if (tierLow !== 'admin' && tierLow !== 'staff' && tierLow !== 'owner') {
                    const reason = await storage.getSetting('maintenance_reason', 'Bakim calismasi devam ediyor.');
                    return res.status(503).json({
                        ok: false,
                        code: 'MAINTENANCE',
                        message: 'Bakim Modu: ' + reason
                    });
                }
            }

            if (record.banned) {
                notifyEvent({ type: 'BANNED_KEY', key: record.key, hwid, reason: record.banReason });
                return res.status(403).json({
                    ok: false,
                    code: 'BANNED',
                    message: record.banReason ? ('Anahtar banlandi: ' + record.banReason) : 'Bu anahtar banlanmistir.'
                });
            }

            if (record.frozen) {
                return res.status(403).json({
                    ok: false,
                    code: 'FROZEN',
                    message: 'Bu lisans gecici olarak dondurulmustur.'
                });
            }

            const now = Date.now();
            if (record.expiresAt !== null && now > record.expiresAt) {
                return res.status(403).json({
                    ok: false,
                    code: 'EXPIRED',
                    message: 'Lisans sureniz dolmustur.'
                });
            }

            let boundNow = false;
            if (!record.hwid) {
                record.hwid = hwid;
                record.firstUsedAt = now;
                boundNow = true;
            } else if (record.hwid !== hwid) {
                await storage.appendAuditLog('AUTH_HWID_MISMATCH', 'client', record.key, `expected=${record.hwid.slice(0, 12)} got=${hwid.slice(0, 12)}`);
                notifyEvent({ type: 'HWID_MISMATCH', key: record.key, hwid, expectedHwid: record.hwid, discordId: record.discordId });
                return res.status(403).json({
                    ok: false,
                    code: 'HWID_MISMATCH',
                    message: 'Bu key baska bir bilgisayara kilitli! Discord uzerinden /resethwid iste.'
                });
            }

            record.lastSeenAt = now;
            record.lastIp = '';
            record.useCount = (record.useCount || 0) + 1;
            await storage.saveLicense(record);
            await storage.clearSessionKick(record.key);
            await storage.upsertHeartbeatSession({
                key: record.key,
                tier: record.tier,
                discordId: record.discordId,
                mcName: req.body && req.body.mcName,
                clientVersion: req.body && req.body.clientVersion
            });

            if (boundNow) {
                await storage.appendAuditLog('AUTH_FIRST_BIND', 'client', record.key, `hwid=${hwid.slice(0, 12)}`);
            }
            notifyEvent({
                type: boundNow ? 'FIRST_BIND' : 'LOGIN_OK',
                key: record.key,
                tier: record.tier,
                hwid,
                discordId: record.discordId
            });

            const timestamp = now;
            const secret = getSecret();
            const sig = signVerificationResponse({
                ok: true,
                key: record.key,
                hwid: record.hwid,
                tier: record.tier,
                expiresAt: record.expiresAt,
                discordId: record.discordId || '',
                nonce,
                timestamp
            }, secret);

            return res.json({
                ok: true,
                code: 'OK',
                message: boundNow ? 'Lisans aktif edildi ve bu bilgisayara kilitlendi.' : 'Lisans dogrulandi.',
                key: record.key,
                hwid: record.hwid,
                tier: record.tier,
                expiresAt: record.expiresAt,
                discordId: record.discordId || '',
                nonce,
                timestamp,
                sig
            });
        } catch (err) {
            console.error('[AuthServer] /api/verify hata:', err);
            return res.status(500).json({
                ok: false,
                code: 'SERVER_ERROR',
                message: 'Sunucu dogrulama hatasi.'
            });
        }
    });

    app.post('/api/heartbeat', async (req, res) => {
        try {
            const key = storage.normalizeKey(req.body && req.body.key);
            const hwid = storage.normalizeHwid(req.body && req.body.hwid);
            const nonce = String((req.body && req.body.nonce) || '');
            const mcName = String((req.body && req.body.mcName) || '');
            const clientVersion = String((req.body && req.body.clientVersion) || '');

            if (!key || !hwid) {
                return res.status(400).json({ ok: false, code: 'INVALID_FORMAT', action: 'SHUTDOWN', message: 'Gecersiz oturum.' });
            }

            const record = await storage.getLicense(key);
            if (!record || record.banned || record.frozen || (record.expiresAt !== null && Date.now() > record.expiresAt) || record.hwid !== hwid) {
                return res.status(403).json({
                    ok: false,
                    code: record && record.banned ? 'BANNED' : 'REVOKED',
                    action: 'SHUTDOWN',
                    message: 'Lisans gecersiz veya iptal edildi.'
                });
            }

            const maint = await storage.getSetting('maintenance_mode', '0');
            if (maint === '1') {
                const tierLow = String(record.tier || '').toLowerCase();
                if (tierLow !== 'admin' && tierLow !== 'staff' && tierLow !== 'owner') {
                    const reason = await storage.getSetting('maintenance_reason', 'Bakim calismasi devam ediyor.');
                    return res.status(503).json({
                        ok: false,
                        code: 'MAINTENANCE',
                        action: 'MAINTENANCE',
                        message: 'Bakim Modu: ' + reason
                    });
                }
            }

            const sess = await storage.upsertHeartbeatSession({
                key: record.key,
                tier: record.tier,
                discordId: record.discordId,
                mcName,
                clientVersion
            });

            const kicked = Boolean(sess && (sess.kick_requested === true || sess.kick_requested === 'true' || sess.kick_requested === 't' || Number(sess.kick_requested) === 1));
            if (kicked) {
                await storage.clearSessionKick(record.key);
                return res.status(403).json({
                    ok: false,
                    code: 'SESSION_KICKED',
                    action: 'SHUTDOWN',
                    message: sess.kick_reason || 'Oturum yonetici tarafindan kapatildi.'
                });
            }

            const timestamp = Date.now();
            const secret = getSecret();
            const sig = signVerificationResponse({
                ok: true,
                key: record.key,
                hwid: record.hwid,
                tier: record.tier,
                expiresAt: record.expiresAt,
                discordId: record.discordId || '',
                nonce,
                timestamp
            }, secret);

            return res.json({
                ok: true,
                code: 'OK',
                action: 'OK',
                key: record.key,
                hwid: record.hwid,
                tier: record.tier,
                expiresAt: record.expiresAt,
                discordId: record.discordId || '',
                nonce,
                timestamp,
                sig
            });
        } catch (err) {
            return res.status(500).json({ ok: false, code: 'SERVER_ERROR', action: 'OK', message: 'Sunucu hatasi.' });
        }
    });

    // ==================== ADMIN WEB PANEL ====================
    const adminFallbackSecret = crypto.randomBytes(32).toString('hex');
    const getAdminCookieSecret = () => getSecret() || adminFallbackSecret;
    const adminFailMap = new Map();

    const signAdminSession = (actor, expMs) => {
        const cleanActor = String(actor || 'ADMIN').replace(/\|/g, '_');
        const data = `ADMIN|${cleanActor}|${expMs}`;
        const sig = crypto.createHmac('sha256', getAdminCookieSecret()).update(data, 'utf8').digest('hex');
        return Buffer.from(`${data}|${sig}`, 'utf8').toString('base64url');
    };

    const verifyAdminSession = (token) => {
        if (!token || typeof token !== 'string') return null;
        try {
            const raw = Buffer.from(token, 'base64url').toString('utf8');
            const parts = raw.split('|');
            if (parts.length !== 4 || parts[0] !== 'ADMIN') return null;
            const actor = parts[1];
            const expMs = Number(parts[2]);
            const gotSig = parts[3];
            if (!Number.isFinite(expMs) || Date.now() > expMs) return null;
            const expectedSig = crypto.createHmac('sha256', getAdminCookieSecret())
                .update(`ADMIN|${actor}|${expMs}`, 'utf8')
                .digest('hex');
            if (gotSig.length !== expectedSig.length) return null;
            if (!crypto.timingSafeEqual(Buffer.from(gotSig, 'utf8'), Buffer.from(expectedSig, 'utf8'))) return null;
            return { actor, expMs };
        } catch (_e) {
            return null;
        }
    };

    const readCookie = (req, name) => {
        const header = req.headers && req.headers.cookie;
        if (!header) return '';
        for (const seg of String(header).split(';')) {
            const idx = seg.indexOf('=');
            if (idx <= 0) continue;
            if (seg.slice(0, idx).trim() === name) {
                return decodeURIComponent(seg.slice(idx + 1).trim());
            }
        }
        return '';
    };

    const requireAdmin = (req, res, next) => {
        const sess = verifyAdminSession(readCookie(req, 'polar_admin_sess'));
        if (!sess) {
            return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', message: 'Admin oturumu gerekli.' });
        }
        req.adminActor = sess.actor;
        return next();
    };

    const parseDurationMs = (input) => {
        const raw = String(input || '').trim().toLowerCase();
        if (!raw || raw === 'lifetime' || raw === 'perm' || raw === 'forever' || raw === 'sinirsiz') {
            return null;
        }
        const m = /^(\d+)\s*([mhdwy])$/.exec(raw);
        if (!m) return undefined;
        const val = parseInt(m[1], 10);
        if (val <= 0) return undefined;
        const mult = { m: 60000, h: 3600000, d: 86400000, w: 604800000, y: 31536000000 }[m[2]];
        return val * mult;
    };

    const generateKey = (prefix = 'POLAR') => {
        const cleanPrefix = String(prefix || 'POLAR').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 10) || 'POLAR';
        const seg = () => crypto.randomBytes(2).toString('hex').toUpperCase();
        return `${cleanPrefix}-${seg()}-${seg()}-${seg()}`;
    };

    app.get('/admin', (_req, res) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(getAdminPanelHtml());
    });

    app.post('/api/admin/login', async (req, res) => {
        try {
            const ip = getClientIp(req) || 'unknown';
            const now = Date.now();
            const failRec = adminFailMap.get(ip);
            if (failRec && failRec.until > now && failRec.count >= 8) {
                return res.status(429).json({ ok: false, message: 'Cok fazla hatali deneme. Biraz bekleyin.' });
            }

            const secretInput = String((req.body && req.body.secret) || '').trim();
            if (!secretInput) {
                return res.status(400).json({ ok: false, message: 'Admin key veya token girin.' });
            }

            let actor = null;
            const masterToken = (process.env.ADMIN_PANEL_TOKEN || process.env.RESPONSE_SIGNING_SECRET || '').trim();
            if (masterToken && secretInput.length === masterToken.length
                && crypto.timingSafeEqual(Buffer.from(secretInput, 'utf8'), Buffer.from(masterToken, 'utf8'))) {
                actor = 'MASTER_ADMIN';
            } else {
                const record = await storage.getLicense(secretInput);
                const tierLow = record ? String(record.tier || '').toLowerCase() : '';
                if (record && !record.banned && !record.frozen
                    && (record.expiresAt === null || now <= record.expiresAt)
                    && (tierLow === 'admin' || tierLow === 'staff' || tierLow === 'owner')) {
                    actor = record.key;
                }
            }

            if (!actor) {
                const nextCount = (failRec && failRec.until > now ? failRec.count : 0) + 1;
                adminFailMap.set(ip, { count: nextCount, until: now + 5 * 60 * 1000 });
                return res.status(403).json({ ok: false, message: 'Gecersiz admin anahtari veya token.' });
            }

            adminFailMap.delete(ip);
            const expMs = now + 12 * 3600 * 1000;
            const token = signAdminSession(actor, expMs);
            res.setHeader('Set-Cookie', `polar_admin_sess=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
            await storage.appendAuditLog('ADMIN_PANEL_LOGIN', actor, 'panel', 'Web panel girisi');
            return res.json({ ok: true, actor });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'Giris sirasinda sunucu hatasi.' });
        }
    });

    app.post('/api/admin/logout', (_req, res) => {
        res.setHeader('Set-Cookie', 'polar_admin_sess=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
        return res.json({ ok: true });
    });

    app.get('/api/admin/overview', requireAdmin, async (_req, res) => {
        try {
            const [stats, rawLicenses, sessions, blacklist, logs, maint, maintReason] = await Promise.all([
                storage.getStats(),
                storage.listAllLicenses(),
                storage.listActiveSessions(90000),
                storage.listHwidBans(50),
                storage.getRecentAuditLogs(30),
                storage.getSetting('maintenance_mode', '0'),
                storage.getSetting('maintenance_reason', '')
            ]);
            const licenses = rawLicenses.map((r) => ({
                key: r.key,
                tier: r.tier,
                hwid: r.hwid,
                discordId: r.discordId,
                createdBy: r.createdBy,
                note: r.note,
                createdAt: r.createdAt,
                expiresAt: r.expiresAt,
                firstUsedAt: r.firstUsedAt,
                lastSeenAt: r.lastSeenAt,
                useCount: r.useCount,
                hwidResets: r.hwidResets,
                banned: r.banned,
                banReason: r.banReason,
                frozen: r.frozen,
                frozenRemainingMs: r.frozenRemainingMs
            }));
            return res.json({
                ok: true,
                storageMode: storage.getStorageMode(),
                maintenance: maint === '1',
                maintenanceReason: maintReason || '',
                stats,
                licenses,
                sessions,
                blacklist,
                logs
            });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'Veriler yuklenemedi.' });
        }
    });

    app.post('/api/admin/license/create', requireAdmin, async (req, res) => {
        try {
            const tier = String((req.body && req.body.tier) || 'USER').trim().toUpperCase().slice(0, 16) || 'USER';
            const durMs = parseDurationMs(req.body && req.body.duration);
            if (durMs === undefined) {
                return res.status(400).json({ ok: false, message: 'Gecersiz sure formati (orn: 7d, 30d, lifetime).' });
            }
            const prefix = req.body && req.body.prefix;
            const discordId = String((req.body && req.body.discordId) || '').replace(/\D/g, '') || null;
            const note = String((req.body && req.body.note) || '').slice(0, 120);
            const now = Date.now();
            const key = generateKey(prefix);
            const license = await storage.saveLicense({
                key,
                tier,
                discordId,
                createdBy: req.adminActor,
                note,
                createdAt: now,
                expiresAt: durMs === null ? null : now + durMs
            });
            await storage.appendAuditLog('PANEL_KEY_CREATE', req.adminActor, key, `tier=${tier}`);
            return res.json({ ok: true, license });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'Key olusturulamadi.' });
        }
    });

    app.post('/api/admin/license/add-time', requireAdmin, async (req, res) => {
        try {
            const key = storage.normalizeKey(req.body && req.body.key);
            const durMs = parseDurationMs(req.body && req.body.duration);
            if (!key || durMs === undefined) {
                return res.status(400).json({ ok: false, message: 'Gecersiz key veya sure formati.' });
            }
            const record = await storage.getLicense(key);
            if (!record) return res.status(404).json({ ok: false, message: 'Key bulunamadi.' });

            if (durMs === null) {
                record.expiresAt = null;
                record.frozenRemainingMs = null;
            } else if (record.frozen) {
                if (record.frozenRemainingMs !== null) {
                    record.frozenRemainingMs = (record.frozenRemainingMs || 0) + durMs;
                }
            } else {
                const base = Math.max(Date.now(), record.expiresAt || Date.now());
                record.expiresAt = base + durMs;
            }
            await storage.saveLicense(record);
            await storage.appendAuditLog('PANEL_KEY_ADD_TIME', req.adminActor, key, String(req.body.duration));
            return res.json({ ok: true });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'Sure eklenemedi.' });
        }
    });

    app.post('/api/admin/license/reset-hwid', requireAdmin, async (req, res) => {
        try {
            const key = storage.normalizeKey(req.body && req.body.key);
            const record = await storage.getLicense(key);
            if (!record) return res.status(404).json({ ok: false, message: 'Key bulunamadi.' });
            record.hwid = null;
            record.hwidResets = (record.hwidResets || 0) + 1;
            await storage.saveLicense(record);
            await storage.appendAuditLog('PANEL_RESET_HWID', req.adminActor, key, '');
            return res.json({ ok: true });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'HWID sifirlanamadi.' });
        }
    });

    app.post('/api/admin/license/freeze', requireAdmin, async (req, res) => {
        try {
            const key = storage.normalizeKey(req.body && req.body.key);
            const frozen = Boolean(req.body && req.body.frozen);
            const record = await storage.getLicense(key);
            if (!record) return res.status(404).json({ ok: false, message: 'Key bulunamadi.' });

            const now = Date.now();
            if (frozen && !record.frozen) {
                record.frozen = true;
                record.frozenRemainingMs = record.expiresAt === null ? null : Math.max(0, record.expiresAt - now);
            } else if (!frozen && record.frozen) {
                record.frozen = false;
                if (record.frozenRemainingMs !== null && record.frozenRemainingMs !== undefined) {
                    record.expiresAt = now + record.frozenRemainingMs;
                }
                record.frozenRemainingMs = null;
            }
            await storage.saveLicense(record);
            await storage.appendAuditLog(frozen ? 'PANEL_FREEZE' : 'PANEL_UNFREEZE', req.adminActor, key, '');
            return res.json({ ok: true });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'Islem basarisiz.' });
        }
    });

    app.post('/api/admin/license/ban', requireAdmin, async (req, res) => {
        try {
            const key = storage.normalizeKey(req.body && req.body.key);
            const banned = Boolean(req.body && req.body.banned);
            const reason = String((req.body && req.body.reason) || '').slice(0, 120);
            const record = await storage.getLicense(key);
            if (!record) return res.status(404).json({ ok: false, message: 'Key bulunamadi.' });
            record.banned = banned;
            record.banReason = banned ? reason : '';
            await storage.saveLicense(record);
            await storage.appendAuditLog(banned ? 'PANEL_BAN' : 'PANEL_UNBAN', req.adminActor, key, reason);
            return res.json({ ok: true });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'Ban islemi basarisiz.' });
        }
    });

    app.post('/api/admin/license/delete', requireAdmin, async (req, res) => {
        try {
            const key = storage.normalizeKey(req.body && req.body.key);
            const removed = await storage.deleteLicense(key);
            if (!removed) return res.status(404).json({ ok: false, message: 'Key bulunamadi.' });
            await storage.appendAuditLog('PANEL_DELETE', req.adminActor, key, '');
            return res.json({ ok: true });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'Silme basarisiz.' });
        }
    });

    app.post('/api/admin/sessions/kick', requireAdmin, async (req, res) => {
        try {
            const key = storage.normalizeKey(req.body && req.body.key);
            const reason = String((req.body && req.body.reason) || 'Yonetici tarafindan sonlandirildi.').slice(0, 120);
            if (!key) return res.status(400).json({ ok: false, message: 'Key gerekli.' });
            await storage.requestSessionKick(key, reason);
            await storage.appendAuditLog('PANEL_KICK', req.adminActor, key, reason);
            return res.json({ ok: true });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'Kick basarisiz.' });
        }
    });

    app.post('/api/admin/maintenance', requireAdmin, async (req, res) => {
        try {
            const enabled = Boolean(req.body && req.body.enabled);
            const reason = String((req.body && req.body.reason) || 'Bakim calismasi devam ediyor.').slice(0, 160);
            await storage.setSetting('maintenance_mode', enabled ? '1' : '0');
            await storage.setSetting('maintenance_reason', reason);
            await storage.appendAuditLog('PANEL_MAINTENANCE', req.adminActor, enabled ? 'ON' : 'OFF', reason);
            return res.json({ ok: true });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'Bakim ayari guncellenemedi.' });
        }
    });

    app.post('/api/admin/hwid/ban', requireAdmin, async (req, res) => {
        try {
            const hwid = storage.normalizeHwid(req.body && req.body.hwid);
            const reason = String((req.body && req.body.reason) || 'Kara liste').slice(0, 120);
            if (!hwid || !/^[0-9A-F]{16,128}$/.test(hwid)) {
                return res.status(400).json({ ok: false, message: 'Gecersiz HEX HWID.' });
            }
            await storage.banHwid(hwid, reason, req.adminActor);
            await storage.appendAuditLog('PANEL_HWID_BAN', req.adminActor, hwid.slice(0, 16), reason);
            return res.json({ ok: true });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'HWID banlanamadi.' });
        }
    });

    app.post('/api/admin/hwid/unban', requireAdmin, async (req, res) => {
        try {
            const hwid = storage.normalizeHwid(req.body && req.body.hwid);
            const removed = await storage.unbanHwid(hwid);
            if (!removed) return res.status(404).json({ ok: false, message: 'HWID kara listede yok.' });
            await storage.appendAuditLog('PANEL_HWID_UNBAN', req.adminActor, hwid.slice(0, 16), '');
            return res.json({ ok: true });
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'HWID ban kaldirilamadi.' });
        }
    });

    return app;
}

module.exports = {
    createAuthApp,
    signVerificationResponse
};
