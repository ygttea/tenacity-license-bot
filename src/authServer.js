const crypto = require('crypto');
const express = require('express');
const storage = require('./storage');

function signVerificationResponse(fields, secret) {
    if (!secret) return '';
    const payload = [
        fields.ok ? '1' : '0',
        fields.key || '',
        fields.hwid || '',
        fields.tier || '',
        fields.expiresAt !== null && fields.expiresAt !== undefined ? String(fields.expiresAt) : 'LIFETIME',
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

    const notifyEvent = (ev) => {
        if (typeof options.onAuthEvent === 'function') {
            Promise.resolve(options.onAuthEvent(ev)).catch(() => {});
        }
    };

    app.get('/', (_req, res) => {
        res.json({
            ok: true,
            service: 'tenacity-license-server',
            db: storage.getStorageMode(),
            uptimeSec: Math.floor(process.uptime())
        });
    });

    app.get('/api/health', (_req, res) => {
        res.json({
            ok: true,
            service: 'tenacity-license-server',
            db: storage.getStorageMode(),
            timestamp: Date.now()
        });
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
                await storage.appendAuditLog('AUTH_BLACKLIST_BLOCK', 'client', key, `hwid=${hwid} ip=${ip}`);
                notifyEvent({ type: 'BLACKLIST', key, hwid, ip, reason: hwidBan.reason });
                return res.status(403).json({
                    ok: false,
                    code: 'HWID_BLACKLISTED',
                    message: 'Bu bilgisayar kara listede: ' + (hwidBan.reason || 'Yasakli cihaz')
                });
            }

            const record = await storage.getLicense(key);
            if (!record) {
                notifyEvent({ type: 'INVALID_KEY', key, hwid, ip });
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
                notifyEvent({ type: 'BANNED_KEY', key: record.key, hwid, ip, reason: record.banReason });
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
                await storage.appendAuditLog('AUTH_HWID_MISMATCH', 'client', record.key, `expected=${record.hwid.slice(0, 12)} got=${hwid.slice(0, 12)} ip=${ip}`);
                notifyEvent({ type: 'HWID_MISMATCH', key: record.key, hwid, expectedHwid: record.hwid, ip, discordId: record.discordId });
                return res.status(403).json({
                    ok: false,
                    code: 'HWID_MISMATCH',
                    message: 'Bu key baska bir bilgisayara kilitli! Discord uzerinden /resethwid iste.'
                });
            }

            record.lastSeenAt = now;
            record.lastIp = ip;
            record.useCount = (record.useCount || 0) + 1;
            await storage.saveLicense(record);

            if (boundNow) {
                await storage.appendAuditLog('AUTH_FIRST_BIND', 'client', record.key, `hwid=${hwid.slice(0, 12)} ip=${ip}`);
            }
            notifyEvent({
                type: boundNow ? 'FIRST_BIND' : 'LOGIN_OK',
                key: record.key,
                tier: record.tier,
                hwid,
                ip,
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
                discordId: record.discordId,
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

    return app;
}

module.exports = {
    createAuthApp,
    signVerificationResponse
};
