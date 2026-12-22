const crypto = require('crypto');
const { Readable } = require('stream');
const express = require('express');
const storage = require('./storage');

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

            if (sess && Number(sess.kick_requested)) {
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

    return app;
}

module.exports = {
    createAuthApp,
    signVerificationResponse
};
