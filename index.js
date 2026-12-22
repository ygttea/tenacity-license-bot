require('dotenv').config();
const storage = require('./src/storage');
const { createAuthApp } = require('./src/authServer');
const { startDiscordBot, sendAuthLogEmbed } = require('./src/bot');

async function main() {
    await storage.initStorage();

    const app = createAuthApp({
        onAuthEvent: (ev) => sendAuthLogEmbed(ev)
    });
    const port = parseInt(process.env.PORT || '3000', 10);

    app.listen(port, '0.0.0.0', () => {
        console.log(`[AuthServer] Dinleniyor: http://0.0.0.0:${port} (db=${storage.getStorageMode()})`);
    });

    await startDiscordBot();
}

main().catch((err) => {
    console.error('[Fatal] Baslatma hatasi:', err);
    process.exit(1);
});
