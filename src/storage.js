const fs = require('fs');
const path = require('path');

let mode = 'sqlite';
let pgPool = null;
let sqliteDb = null;
const sqliteFilePath = path.join(__dirname, '..', 'data', 'tenacity_licenses.sqlite');
let persistChain = Promise.resolve();

function normalizeKey(key) {
    return String(key || '').trim().toUpperCase();
}

function normalizeHwid(hwid) {
    return String(hwid || '').trim().toUpperCase();
}

function rowToLicense(row) {
    if (!row) return null;
    return {
        key: row.license_key,
        tier: row.tier || 'VIP',
        hwid: row.hwid || null,
        discordId: row.discord_id || null,
        createdBy: row.created_by || null,
        note: row.note || '',
        createdAt: Number(row.created_at),
        expiresAt: row.expires_at !== null && row.expires_at !== undefined ? Number(row.expires_at) : null,
        firstUsedAt: row.first_used_at !== null && row.first_used_at !== undefined ? Number(row.first_used_at) : null,
        lastSeenAt: row.last_seen_at !== null && row.last_seen_at !== undefined ? Number(row.last_seen_at) : null,
        useCount: Number(row.use_count || 0),
        hwidResets: Number(row.hwid_resets || 0),
        lastIp: row.last_ip || '',
        banned: Boolean(Number(row.banned)),
        banReason: row.ban_reason || '',
        frozen: Boolean(Number(row.frozen)),
        frozenRemainingMs: row.frozen_remaining_ms !== null && row.frozen_remaining_ms !== undefined
            ? Number(row.frozen_remaining_ms) : null
    };
}

const SCHEMA_STATEMENTS = [
    `CREATE TABLE IF NOT EXISTS licenses (
        license_key TEXT PRIMARY KEY,
        tier TEXT NOT NULL DEFAULT 'VIP',
        hwid TEXT,
        discord_id TEXT,
        created_by TEXT,
        note TEXT DEFAULT '',
        created_at BIGINT NOT NULL,
        expires_at BIGINT,
        first_used_at BIGINT,
        last_seen_at BIGINT,
        use_count INTEGER NOT NULL DEFAULT 0,
        hwid_resets INTEGER NOT NULL DEFAULT 0,
        last_ip TEXT DEFAULT '',
        banned INTEGER NOT NULL DEFAULT 0,
        ban_reason TEXT DEFAULT '',
        frozen INTEGER NOT NULL DEFAULT 0,
        frozen_remaining_ms BIGINT
    );`,
    `CREATE TABLE IF NOT EXISTS hwid_blacklist (
        hwid TEXT PRIMARY KEY,
        reason TEXT DEFAULT '',
        banned_by TEXT DEFAULT '',
        created_at BIGINT NOT NULL
    );`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        actor TEXT DEFAULT '',
        target TEXT DEFAULT '',
        details TEXT DEFAULT '',
        created_at BIGINT NOT NULL
    );`,
    `CREATE TABLE IF NOT EXISTS settings (
        k TEXT PRIMARY KEY,
        v TEXT DEFAULT ''
    );`,
    `CREATE TABLE IF NOT EXISTS active_sessions (
        license_key TEXT PRIMARY KEY,
        tier TEXT DEFAULT 'VIP',
        discord_id TEXT,
        mc_name TEXT DEFAULT '',
        client_version TEXT DEFAULT '',
        last_heartbeat BIGINT NOT NULL,
        kick_requested INTEGER NOT NULL DEFAULT 0,
        kick_reason TEXT DEFAULT ''
    );`
];

const PG_SCHEMA_STATEMENTS = [
    `CREATE TABLE IF NOT EXISTS licenses (
        license_key TEXT PRIMARY KEY,
        tier TEXT NOT NULL DEFAULT 'VIP',
        hwid TEXT,
        discord_id TEXT,
        created_by TEXT,
        note TEXT DEFAULT '',
        created_at BIGINT NOT NULL,
        expires_at BIGINT,
        first_used_at BIGINT,
        last_seen_at BIGINT,
        use_count INTEGER NOT NULL DEFAULT 0,
        hwid_resets INTEGER NOT NULL DEFAULT 0,
        last_ip TEXT DEFAULT '',
        banned BOOLEAN NOT NULL DEFAULT FALSE,
        ban_reason TEXT DEFAULT '',
        frozen BOOLEAN NOT NULL DEFAULT FALSE,
        frozen_remaining_ms BIGINT
    );`,
    `CREATE TABLE IF NOT EXISTS hwid_blacklist (
        hwid TEXT PRIMARY KEY,
        reason TEXT DEFAULT '',
        banned_by TEXT DEFAULT '',
        created_at BIGINT NOT NULL
    );`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
        id SERIAL PRIMARY KEY,
        action TEXT NOT NULL,
        actor TEXT DEFAULT '',
        target TEXT DEFAULT '',
        details TEXT DEFAULT '',
        created_at BIGINT NOT NULL
    );`,
    `CREATE TABLE IF NOT EXISTS settings (
        k TEXT PRIMARY KEY,
        v TEXT DEFAULT ''
    );`,
    `CREATE TABLE IF NOT EXISTS active_sessions (
        license_key TEXT PRIMARY KEY,
        tier TEXT DEFAULT 'VIP',
        discord_id TEXT,
        mc_name TEXT DEFAULT '',
        client_version TEXT DEFAULT '',
        last_heartbeat BIGINT NOT NULL,
        kick_requested BOOLEAN NOT NULL DEFAULT FALSE,
        kick_reason TEXT DEFAULT ''
    );`
];

async function initStorage(overrideDbFile) {
    const dbUrl = (process.env.DATABASE_URL || '').trim();
    if (dbUrl) {
        const { Pool } = require('pg');
        pgPool = new Pool({
            connectionString: dbUrl,
            ssl: dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1')
                ? false
                : { rejectUnauthorized: false }
        });
        for (const sql of PG_SCHEMA_STATEMENTS) {
            await pgPool.query(sql);
        }
        // Safe migrations for existing postgres tables
        await pgPool.query('ALTER TABLE licenses ADD COLUMN IF NOT EXISTS hwid_resets INTEGER NOT NULL DEFAULT 0;');
        await pgPool.query("ALTER TABLE licenses ADD COLUMN IF NOT EXISTS last_ip TEXT DEFAULT '';");
        await pgPool.query('ALTER TABLE licenses ADD COLUMN IF NOT EXISTS frozen BOOLEAN NOT NULL DEFAULT FALSE;');
        await pgPool.query('ALTER TABLE licenses ADD COLUMN IF NOT EXISTS frozen_remaining_ms BIGINT;');
        mode = 'postgres';
        console.log('[Storage] PostgreSQL SQL aktif (kalici DB).');
        return mode;
    }

    const targetPath = overrideDbFile || sqliteFilePath;
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs();
    if (fs.existsSync(targetPath)) {
        const fileBuf = fs.readFileSync(targetPath);
        sqliteDb = new SQL.Database(fileBuf);
    } else {
        sqliteDb = new SQL.Database();
    }
    sqliteDb.__filePath = targetPath;
    for (const sql of SCHEMA_STATEMENTS) {
        sqliteDb.run(sql);
    }
    flushSqlite();
    mode = 'sqlite';
    console.log('[Storage] SQLite aktif: ' + targetPath);
    return mode;
}

function flushSqlite() {
    if (!sqliteDb) return Promise.resolve();
    const target = sqliteDb.__filePath || sqliteFilePath;
    const data = Buffer.from(sqliteDb.export());
    persistChain = persistChain.then(() => {
        const tmp = target + '.tmp';
        fs.writeFileSync(tmp, data);
        fs.renameSync(tmp, target);
    }).catch((err) => {
        console.error('[Storage] SQLite kaydetme hatasi:', err);
    });
    return persistChain;
}

function sqliteAll(sql, params = []) {
    const stmt = sqliteDb.prepare(sql);
    try {
        stmt.bind(params);
        const rows = [];
        while (stmt.step()) {
            rows.push(stmt.getAsObject());
        }
        return rows;
    } finally {
        stmt.free();
    }
}

function sqliteGet(sql, params = []) {
    const rows = sqliteAll(sql, params);
    return rows.length > 0 ? rows[0] : null;
}

function getStorageMode() {
    return mode;
}

async function getLicense(key) {
    const k = normalizeKey(key);
    if (!k) return null;
    if (pgPool) {
        const res = await pgPool.query('SELECT * FROM licenses WHERE license_key = $1 LIMIT 1', [k]);
        return rowToLicense(res.rows[0]);
    }
    return rowToLicense(sqliteGet('SELECT * FROM licenses WHERE license_key = ? LIMIT 1', [k]));
}

async function saveLicense(record) {
    const rec = Object.assign({}, record, { key: normalizeKey(record.key) });
    const params = [
        rec.key,
        rec.tier || 'VIP',
        rec.hwid ? normalizeHwid(rec.hwid) : null,
        rec.discordId || null,
        rec.createdBy || null,
        rec.note || '',
        rec.createdAt || Date.now(),
        rec.expiresAt !== undefined ? rec.expiresAt : null,
        rec.firstUsedAt !== undefined ? rec.firstUsedAt : null,
        rec.lastSeenAt !== undefined ? rec.lastSeenAt : null,
        rec.useCount || 0,
        rec.hwidResets || 0,
        rec.lastIp || '',
        pgPool ? Boolean(rec.banned) : (rec.banned ? 1 : 0),
        rec.banReason || '',
        pgPool ? Boolean(rec.frozen) : (rec.frozen ? 1 : 0),
        rec.frozenRemainingMs !== undefined ? rec.frozenRemainingMs : null
    ];

    if (pgPool) {
        await pgPool.query(`
            INSERT INTO licenses (
                license_key, tier, hwid, discord_id, created_by, note,
                created_at, expires_at, first_used_at, last_seen_at,
                use_count, hwid_resets, last_ip, banned, ban_reason, frozen, frozen_remaining_ms
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
            ON CONFLICT (license_key) DO UPDATE SET
                tier = EXCLUDED.tier,
                hwid = EXCLUDED.hwid,
                discord_id = EXCLUDED.discord_id,
                created_by = EXCLUDED.created_by,
                note = EXCLUDED.note,
                expires_at = EXCLUDED.expires_at,
                first_used_at = EXCLUDED.first_used_at,
                last_seen_at = EXCLUDED.last_seen_at,
                use_count = EXCLUDED.use_count,
                hwid_resets = EXCLUDED.hwid_resets,
                last_ip = EXCLUDED.last_ip,
                banned = EXCLUDED.banned,
                ban_reason = EXCLUDED.ban_reason,
                frozen = EXCLUDED.frozen,
                frozen_remaining_ms = EXCLUDED.frozen_remaining_ms
        `, params);
        return getLicense(rec.key);
    }

    sqliteDb.run(`
        INSERT INTO licenses (
            license_key, tier, hwid, discord_id, created_by, note,
            created_at, expires_at, first_used_at, last_seen_at,
            use_count, hwid_resets, last_ip, banned, ban_reason, frozen, frozen_remaining_ms
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(license_key) DO UPDATE SET
            tier = excluded.tier,
            hwid = excluded.hwid,
            discord_id = excluded.discord_id,
            created_by = excluded.created_by,
            note = excluded.note,
            expires_at = excluded.expires_at,
            first_used_at = excluded.first_used_at,
            last_seen_at = excluded.last_seen_at,
            use_count = excluded.use_count,
            hwid_resets = excluded.hwid_resets,
            last_ip = excluded.last_ip,
            banned = excluded.banned,
            ban_reason = excluded.ban_reason,
            frozen = excluded.frozen,
            frozen_remaining_ms = excluded.frozen_remaining_ms
    `, params);
    await flushSqlite();
    return getLicense(rec.key);
}

async function deleteLicense(key) {
    const k = normalizeKey(key);
    if (pgPool) {
        const res = await pgPool.query('DELETE FROM licenses WHERE license_key = $1', [k]);
        return res.rowCount > 0;
    }
    sqliteDb.run('DELETE FROM licenses WHERE license_key = ?', [k]);
    const changes = sqliteDb.getRowsModified();
    if (changes > 0) await flushSqlite();
    return changes > 0;
}

async function purgeExpiredLicenses() {
    const now = Date.now();
    if (pgPool) {
        const res = await pgPool.query('DELETE FROM licenses WHERE expires_at IS NOT NULL AND expires_at < $1 AND frozen = FALSE', [now]);
        return res.rowCount;
    }
    sqliteDb.run('DELETE FROM licenses WHERE expires_at IS NOT NULL AND expires_at < ? AND frozen = 0', [now]);
    const changes = sqliteDb.getRowsModified();
    if (changes > 0) await flushSqlite();
    return changes;
}

async function findLicensesByDiscordId(discordId) {
    const id = String(discordId || '').trim();
    if (!id) return [];
    if (pgPool) {
        const res = await pgPool.query('SELECT * FROM licenses WHERE discord_id = $1 ORDER BY created_at DESC', [id]);
        return res.rows.map(rowToLicense);
    }
    return sqliteAll('SELECT * FROM licenses WHERE discord_id = ? ORDER BY created_at DESC', [id]).map(rowToLicense);
}

async function listAllLicenses() {
    if (pgPool) {
        const res = await pgPool.query('SELECT * FROM licenses ORDER BY created_at DESC');
        return res.rows.map(rowToLicense);
    }
    return sqliteAll('SELECT * FROM licenses ORDER BY created_at DESC').map(rowToLicense);
}

async function banHwid(hwid, reason, bannedBy) {
    const h = normalizeHwid(hwid);
    if (!h) return;
    const now = Date.now();
    if (pgPool) {
        await pgPool.query(`
            INSERT INTO hwid_blacklist (hwid, reason, banned_by, created_at)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (hwid) DO UPDATE SET reason = EXCLUDED.reason, banned_by = EXCLUDED.banned_by, created_at = EXCLUDED.created_at
        `, [h, reason || 'Kara liste', bannedBy || '', now]);
        return;
    }
    sqliteDb.run(`
        INSERT INTO hwid_blacklist (hwid, reason, banned_by, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(hwid) DO UPDATE SET reason = excluded.reason, banned_by = excluded.banned_by, created_at = excluded.created_at
    `, [h, reason || 'Kara liste', bannedBy || '', now]);
    await flushSqlite();
}

async function unbanHwid(hwid) {
    const h = normalizeHwid(hwid);
    if (pgPool) {
        const res = await pgPool.query('DELETE FROM hwid_blacklist WHERE hwid = $1', [h]);
        return res.rowCount > 0;
    }
    sqliteDb.run('DELETE FROM hwid_blacklist WHERE hwid = ?', [h]);
    const changes = sqliteDb.getRowsModified();
    if (changes > 0) await flushSqlite();
    return changes > 0;
}

async function getHwidBan(hwid) {
    const h = normalizeHwid(hwid);
    if (!h) return null;
    if (pgPool) {
        const res = await pgPool.query('SELECT * FROM hwid_blacklist WHERE hwid = $1 LIMIT 1', [h]);
        return res.rows[0] || null;
    }
    return sqliteGet('SELECT * FROM hwid_blacklist WHERE hwid = ? LIMIT 1', [h]);
}

async function countBlacklistedHwids() {
    if (pgPool) {
        const res = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM hwid_blacklist');
        return res.rows[0].cnt;
    }
    const row = sqliteGet('SELECT COUNT(*) AS cnt FROM hwid_blacklist');
    return row ? Number(row.cnt) : 0;
}

async function listHwidBans(limit = 50) {
    const lim = Math.max(1, Math.min(200, Number(limit) || 50));
    if (pgPool) {
        const res = await pgPool.query('SELECT * FROM hwid_blacklist ORDER BY created_at DESC LIMIT $1', [lim]);
        return res.rows;
    }
    return sqliteAll('SELECT * FROM hwid_blacklist ORDER BY created_at DESC LIMIT ?', [lim]);
}

async function appendAuditLog(action, actor, target, details) {
    const now = Date.now();
    if (pgPool) {
        await pgPool.query(
            'INSERT INTO audit_logs (action, actor, target, details, created_at) VALUES ($1,$2,$3,$4,$5)',
            [String(action), String(actor || ''), String(target || ''), String(details || ''), now]
        );
        return;
    }
    sqliteDb.run(
        'INSERT INTO audit_logs (action, actor, target, details, created_at) VALUES (?,?,?,?,?)',
        [String(action), String(actor || ''), String(target || ''), String(details || ''), now]
    );
    await flushSqlite();
}

async function getRecentAuditLogs(limit = 15) {
    const lim = Math.max(1, Math.min(30, Number(limit) || 15));
    if (pgPool) {
        const res = await pgPool.query('SELECT * FROM audit_logs ORDER BY id DESC LIMIT $1', [lim]);
        return res.rows;
    }
    return sqliteAll('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?', [lim]);
}

async function getSetting(k, defaultValue = '') {
    if (pgPool) {
        const res = await pgPool.query('SELECT v FROM settings WHERE k = $1 LIMIT 1', [k]);
        return res.rows[0] ? res.rows[0].v : defaultValue;
    }
    const row = sqliteGet('SELECT v FROM settings WHERE k = ? LIMIT 1', [k]);
    return row ? String(row.v) : defaultValue;
}

async function setSetting(k, v) {
    const val = String(v === undefined || v === null ? '' : v);
    if (pgPool) {
        await pgPool.query(
            'INSERT INTO settings (k, v) VALUES ($1, $2) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v',
            [k, val]
        );
        return;
    }
    sqliteDb.run(
        'INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
        [k, val]
    );
    await flushSqlite();
}

async function upsertHeartbeatSession({ key, tier, discordId, mcName, clientVersion }) {
    const k = normalizeKey(key);
    const now = Date.now();
    const cleanMc = String(mcName || '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16);
    if (pgPool) {
        await pgPool.query(`
            INSERT INTO active_sessions (license_key, tier, discord_id, mc_name, client_version, last_heartbeat, kick_requested, kick_reason)
            VALUES ($1, $2, $3, $4, $5, $6, FALSE, '')
            ON CONFLICT (license_key) DO UPDATE SET
                tier = EXCLUDED.tier,
                discord_id = EXCLUDED.discord_id,
                mc_name = CASE WHEN EXCLUDED.mc_name <> '' THEN EXCLUDED.mc_name ELSE active_sessions.mc_name END,
                client_version = EXCLUDED.client_version,
                last_heartbeat = EXCLUDED.last_heartbeat
        `, [k, tier || 'VIP', discordId || null, cleanMc, String(clientVersion || ''), now]);
        const res = await pgPool.query('SELECT * FROM active_sessions WHERE license_key = $1 LIMIT 1', [k]);
        return res.rows[0] || null;
    }
    const prev = sqliteGet('SELECT * FROM active_sessions WHERE license_key = ? LIMIT 1', [k]);
    const finalMc = cleanMc || (prev ? String(prev.mc_name || '') : '');
    const kickReq = prev ? Number(prev.kick_requested || 0) : 0;
    const kickReason = prev ? String(prev.kick_reason || '') : '';
    sqliteDb.run(`
        INSERT INTO active_sessions (license_key, tier, discord_id, mc_name, client_version, last_heartbeat, kick_requested, kick_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(license_key) DO UPDATE SET
            tier = excluded.tier,
            discord_id = excluded.discord_id,
            mc_name = excluded.mc_name,
            client_version = excluded.client_version,
            last_heartbeat = excluded.last_heartbeat
    `, [k, tier || 'VIP', discordId || null, finalMc, String(clientVersion || ''), now, kickReq, kickReason]);
    await flushSqlite();
    return sqliteGet('SELECT * FROM active_sessions WHERE license_key = ? LIMIT 1', [k]);
}

async function requestSessionKick(key, reason) {
    const k = normalizeKey(key);
    const msg = String(reason || 'Oturum yonetici tarafindan sonlandirildi.').slice(0, 120);
    if (pgPool) {
        await pgPool.query(`
            INSERT INTO active_sessions (license_key, last_heartbeat, kick_requested, kick_reason)
            VALUES ($1, $2, TRUE, $3)
            ON CONFLICT (license_key) DO UPDATE SET kick_requested = TRUE, kick_reason = EXCLUDED.kick_reason
        `, [k, Date.now(), msg]);
        return;
    }
    sqliteDb.run(`
        INSERT INTO active_sessions (license_key, last_heartbeat, kick_requested, kick_reason)
        VALUES (?, ?, 1, ?)
        ON CONFLICT(license_key) DO UPDATE SET kick_requested = 1, kick_reason = excluded.kick_reason
    `, [k, Date.now(), msg]);
    await flushSqlite();
}

async function clearSessionKick(key) {
    const k = normalizeKey(key);
    if (pgPool) {
        await pgPool.query("UPDATE active_sessions SET kick_requested = FALSE, kick_reason = '', last_heartbeat = 0 WHERE license_key = $1", [k]);
        return;
    }
    sqliteDb.run("UPDATE active_sessions SET kick_requested = 0, kick_reason = '', last_heartbeat = 0 WHERE license_key = ?", [k]);
    await flushSqlite();
}

async function listActiveSessions(maxAgeMs = 90000) {
    const cutoff = Date.now() - maxAgeMs;
    if (pgPool) {
        const res = await pgPool.query(
            'SELECT * FROM active_sessions WHERE last_heartbeat >= $1 ORDER BY last_heartbeat DESC',
            [cutoff]
        );
        return res.rows;
    }
    return sqliteAll('SELECT * FROM active_sessions WHERE last_heartbeat >= ? ORDER BY last_heartbeat DESC', [cutoff]);
}

async function getStats() {
    const list = await listAllLicenses();
    const now = Date.now();
    const dayAgo = now - 24 * 3600 * 1000;
    let total = list.length;
    let active = 0;
    let bound = 0;
    let banned = 0;
    let frozen = 0;
    let expired = 0;
    let lifetime = 0;
    let totalUses = 0;
    let active24h = 0;

    for (const r of list) {
        totalUses += r.useCount || 0;
        if (r.hwid) bound++;
        if (r.lastSeenAt && r.lastSeenAt >= dayAgo) active24h++;
        if (r.banned) {
            banned++;
            continue;
        }
        if (r.frozen) {
            frozen++;
            continue;
        }
        if (r.expiresAt === null) {
            lifetime++;
            active++;
        } else if (now > r.expiresAt) {
            expired++;
        } else {
            active++;
        }
    }
    const blacklistedHwids = await countBlacklistedHwids();
    return { total, active, bound, banned, frozen, expired, lifetime, totalUses, active24h, blacklistedHwids };
}

module.exports = {
    initStorage,
    getStorageMode,
    normalizeKey,
    normalizeHwid,
    getLicense,
    saveLicense,
    deleteLicense,
    purgeExpiredLicenses,
    findLicensesByDiscordId,
    listAllLicenses,
    banHwid,
    unbanHwid,
    getHwidBan,
    listHwidBans,
    appendAuditLog,
    getRecentAuditLogs,
    getSetting,
    setSetting,
    upsertHeartbeatSession,
    requestSessionKick,
    clearSessionKick,
    listActiveSessions,
    getStats
};
