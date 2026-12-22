const assert = require('assert');
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const execFileAsync = promisify(execFile);

const storage = require('../src/storage');
const { createAuthApp } = require('../src/authServer');
const { generateLicenseKey, parseDurationMs, buildCommands } = require('../src/bot');

async function run() {
    const secret = 'TestSecret91';
    const testDb = path.join(__dirname, '..', 'data', 'test_verify.sqlite');
    if (fs.existsSync(testDb)) fs.unlinkSync(testDb);

    const mode = await storage.initStorage(testDb);
    assert.strictEqual(mode, 'sqlite', 'Expected SQLite storage mode');

    // Verify slash commands schema builds cleanly
    const cmds = buildCommands();
    assert.ok(cmds.length >= 22, 'Expected 22+ slash commands, got ' + cmds.length);

    const sample = generateLicenseKey('TEN');
    assert(/^TEN-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(sample), 'Bad generated key: ' + sample);
    assert.strictEqual(parseDurationMs('lifetime'), null);
    assert.strictEqual(parseDurationMs('7d'), 7 * 24 * 3600 * 1000);

    const kValid = 'TEN-SQL-TEST-0001';
    const kBanned = 'TEN-SQL-TEST-0002';
    const kExpired = 'TEN-SQL-TEST-0003';
    const now = Date.now();

    await storage.saveLicense({
        key: kValid,
        tier: 'VIP',
        hwid: null,
        discordId: '1265282324543701043',
        createdBy: 'owner',
        note: 'sql-test',
        createdAt: now,
        expiresAt: now + 86400000,
        useCount: 0,
        banned: false,
        banReason: '',
        frozen: false,
        frozenRemainingMs: null
    });
    await storage.saveLicense({
        key: kBanned,
        tier: 'VIP',
        hwid: null,
        createdAt: now,
        expiresAt: null,
        banned: true,
        banReason: 'Test Ban'
    });
    await storage.saveLicense({
        key: kExpired,
        tier: 'VIP',
        hwid: null,
        createdAt: now - 100000,
        expiresAt: now - 1000,
        banned: false
    });

    const app = createAuthApp({ secret });
    const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
        const port = server.address().port;
        const baseUrl = `http://127.0.0.1:${port}`;
        const rootDir = path.resolve(__dirname, '..', '..');
        const scratchBin = process.argv[2];

        const { stdout } = await execFileAsync('java', [
            '-cp',
            `${scratchBin};${path.join(rootDir, 'target', 'classes')};${path.join(rootDir, 'src', 'main', 'resources')};${path.join(rootDir, 'libs', '*')}`,
            'VerifyLicenseAuth',
            baseUrl,
            kValid,
            kBanned,
            kExpired,
            secret
        ], { encoding: 'utf8', cwd: rootDir });
        console.log(stdout.trim());

        // Freeze -> FROZEN (403), Unfreeze -> OK (200)
        const recFreeze = await storage.getLicense(kValid);
        const boundHwid = recFreeze.hwid;
        recFreeze.frozen = true;
        recFreeze.frozenRemainingMs = 3600000;
        await storage.saveLicense(recFreeze);

        const frozenResp = await fetch(`${baseUrl}/api/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: kValid, hwid: boundHwid, nonce: 'f1', timestamp: Date.now() })
        });
        assert.strictEqual(frozenResp.status, 403);
        assert.strictEqual((await frozenResp.json()).code, 'FROZEN');

        recFreeze.frozen = false;
        recFreeze.expiresAt = Date.now() + recFreeze.frozenRemainingMs;
        recFreeze.frozenRemainingMs = null;
        await storage.saveLicense(recFreeze);

        // HWID blacklist -> HWID_BLACKLISTED (403)
        await storage.banHwid(boundHwid, 'Kural ihlali', 'owner');
        const blResp = await fetch(`${baseUrl}/api/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: kValid, hwid: boundHwid, nonce: 'b1', timestamp: Date.now() })
        });
        assert.strictEqual(blResp.status, 403);
        assert.strictEqual((await blResp.json()).code, 'HWID_BLACKLISTED');
        await storage.unbanHwid(boundHwid);

        // Maintenance mode -> 503 for VIP
        await storage.setSetting('maintenance_mode', '1');
        const mResp = await fetch(`${baseUrl}/api/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: kValid, hwid: boundHwid, nonce: 'm1', timestamp: Date.now() })
        });
        assert.strictEqual(mResp.status, 503);
        assert.strictEqual((await mResp.json()).code, 'MAINTENANCE');
        await storage.setSetting('maintenance_mode', '0');

        // Different HWID -> HWID_MISMATCH (403), then /resethwid -> 200
        const otherHwid = 'DEADBEEF'.repeat(8);
        const mismatchResp = await fetch(`${baseUrl}/api/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: kValid, hwid: otherHwid, nonce: '1234', timestamp: Date.now() })
        });
        assert.strictEqual(mismatchResp.status, 403);
        assert.strictEqual((await mismatchResp.json()).code, 'HWID_MISMATCH');

        recFreeze.hwid = null;
        await storage.saveLicense(recFreeze);
        const reboundResp = await fetch(`${baseUrl}/api/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: kValid, hwid: otherHwid, nonce: '5678', timestamp: Date.now() })
        });
        assert.strictEqual(reboundResp.status, 200);
        assert.strictEqual((await reboundResp.json()).ok, true);

        const logs = await storage.getRecentAuditLogs(10);
        assert.ok(logs.length >= 2, 'Expected SQL audit log entries');

        console.log('PASS SQLite+Bot+Java Full E2E (cmds=' + cmds.length + ', freeze=403, hwidban=403, maint=503, mismatch=403, rebind=200)');
    } finally {
        server.close();
        if (fs.existsSync(testDb)) fs.unlinkSync(testDb);
    }
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});
