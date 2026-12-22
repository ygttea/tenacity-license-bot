const crypto = require('crypto');
const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    Client,
    EmbedBuilder,
    GatewayIntentBits,
    ModalBuilder,
    PermissionFlagsBits,
    REST,
    Routes,
    SlashCommandBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');
const storage = require('./storage');

let activeClient = null;

function generateLicenseKey(prefix = 'TEN') {
    const seg = () => crypto.randomBytes(2).toString('hex').toUpperCase();
    return `${prefix}-${seg()}-${seg()}-${seg()}`;
}

function parseDurationMs(input) {
    const raw = String(input || '').trim().toLowerCase();
    if (!raw || raw === 'lifetime' || raw === 'perm' || raw === 'forever' || raw === 'sinirsiz') {
        return null;
    }
    const match = /^(\d+)\s*([mhdwy])$/.exec(raw);
    if (!match) {
        return undefined;
    }
    const value = parseInt(match[1], 10);
    if (value <= 0) return undefined;
    const unit = match[2];
    const mult = {
        m: 60 * 1000,
        h: 3600 * 1000,
        d: 24 * 3600 * 1000,
        w: 7 * 24 * 3600 * 1000,
        y: 365 * 24 * 3600 * 1000
    }[unit];
    return value * mult;
}

function formatExpiry(recOrMs) {
    if (recOrMs && typeof recOrMs === 'object') {
        if (recOrMs.frozen) {
            if (recOrMs.frozenRemainingMs === null || recOrMs.frozenRemainingMs === undefined) {
                return 'Dondurulmus (Lifetime)';
            }
            const hours = Math.max(1, Math.round(recOrMs.frozenRemainingMs / 3600000));
            return `Dondurulmus (~${hours} saat kaldi)`;
        }
        return formatExpiry(recOrMs.expiresAt);
    }
    if (recOrMs === null || recOrMs === undefined) return 'Sinirsiz (Lifetime)';
    const ts = Math.floor(recOrMs / 1000);
    return `<t:${ts}:F> (<t:${ts}:R>)`;
}

function hasAdminAccess(interaction) {
    const ownerIds = (process.env.OWNER_IDS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    if (ownerIds.includes(interaction.user.id)) return true;
    if (interaction.guild && interaction.guild.ownerId === interaction.user.id) return true;
    if (interaction.memberPermissions && interaction.memberPermissions.has(PermissionFlagsBits.Administrator)) return true;
    const adminRoleId = (process.env.ADMIN_ROLE_ID || '').trim();
    if (adminRoleId && interaction.member && interaction.member.roles && interaction.member.roles.cache) {
        if (interaction.member.roles.cache.has(adminRoleId)) return true;
    }
    return false;
}

async function grantCustomerRoleIfConfigured(guild, userId) {
    try {
        if (!guild || !userId) return;
        const roleId = await storage.getSetting('customer_role_id', '');
        if (!roleId) return;
        const member = await guild.members.fetch(userId).catch(() => null);
        if (member && !member.roles.cache.has(roleId)) {
            await member.roles.add(roleId).catch(() => {});
        }
    } catch (_err) {
    }
}

async function sendAuthLogEmbed(ev) {
    try {
        if (!activeClient) return;
        const channelId = await storage.getSetting('log_channel_id', '');
        if (!channelId) return;
        const channel = await activeClient.channels.fetch(channelId).catch(() => null);
        if (!channel || !channel.isTextBased()) return;

        let color = 0x00d15b;
        let title = 'Client Girisi';
        const fields = [
            { name: 'Key', value: `\`${ev.key || '-'}\``, inline: true },
            { name: 'HWID', value: ev.hwid ? `\`${ev.hwid.slice(0, 16)}...\`` : '-', inline: true }
        ];
        if (ev.discordId) fields.push({ name: 'Kullanici', value: `<@${ev.discordId}>`, inline: true });

        if (ev.type === 'FIRST_BIND') {
            color = 0x4ea1ff;
            title = 'Yeni Cihaz HWID Kilitlendi';
        } else if (ev.type === 'HWID_MISMATCH') {
            color = 0xf5a623;
            title = 'HWID Uyusmazligi Engellendi';
            if (ev.expectedHwid) fields.push({ name: 'Kayitli HWID', value: `\`${ev.expectedHwid.slice(0, 16)}...\``, inline: true });
        } else if (ev.type === 'BLACKLIST' || ev.type === 'BANNED_KEY') {
            color = 0xff4444;
            title = ev.type === 'BLACKLIST' ? 'Kara Liste HWID Engellendi' : 'Banli Key Denemesi';
            if (ev.reason) fields.push({ name: 'Sebep', value: ev.reason, inline: false });
        } else if (ev.type === 'INVALID_KEY') {
            color = 0x999999;
            title = 'Gecersiz Key Denemesi';
        }

        const embed = new EmbedBuilder()
            .setColor(color)
            .setTitle(title)
            .addFields(fields)
            .setTimestamp();
        await channel.send({ embeds: [embed] }).catch(() => {});
    } catch (_err) {
    }
}

function buildCommands() {
    const tierChoices = [
        { name: 'VIP', value: 'VIP' },
        { name: 'Premium', value: 'Premium' },
        { name: 'Beta', value: 'Beta' },
        { name: 'Partner', value: 'Partner' },
        { name: 'Admin', value: 'Admin' }
    ];

    return [
        new SlashCommandBuilder()
            .setName('genkey')
            .setDescription('Yeni lisans key(leri) olustur (Admin)')
            .addStringOption((o) => o.setName('sure').setDescription('Ornek: 30m, 12h, 1d, 7d, 30d, 1y, lifetime').setRequired(true))
            .addStringOption((o) => o.setName('tier').setDescription('Lisans seviyesi').addChoices(...tierChoices).setRequired(false))
            .addIntegerOption((o) => o.setName('adet').setDescription('1 - 20 arasi').setMinValue(1).setMaxValue(20).setRequired(false))
            .addUserOption((o) => o.setName('kullanici').setDescription('Key kullaniciya atanip DM + rol verilir').setRequired(false))
            .addStringOption((o) => o.setName('not').setDescription('Key notu').setRequired(false)),
        new SlashCommandBuilder()
            .setName('extend')
            .setDescription('Key suresine ekleme yap (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true))
            .addStringOption((o) => o.setName('sure').setDescription('Eklenecek sure: 12h, 1d, 7d, 30d, lifetime').setRequired(true)),
        new SlashCommandBuilder()
            .setName('reduce')
            .setDescription('Key suresinden dusur (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true))
            .addStringOption((o) => o.setName('sure').setDescription('Dusulecek sure: 1h, 1d, 7d').setRequired(true)),
        new SlashCommandBuilder()
            .setName('settier')
            .setDescription('Key seviyesini (tier) degistir (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true))
            .addStringOption((o) => o.setName('tier').setDescription('Yeni tier').addChoices(...tierChoices).setRequired(true)),
        new SlashCommandBuilder()
            .setName('freeze')
            .setDescription('Keyi ve kalan suresini dondur (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true)),
        new SlashCommandBuilder()
            .setName('unfreeze')
            .setDescription('Dondurulan keyi kaldigi sureden devam ettir (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true)),
        new SlashCommandBuilder()
            .setName('resethwid')
            .setDescription('Bir keyin HWID kilidini sifirla (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true))
            .addStringOption((o) => o.setName('sebep').setDescription('Reset sebebi').setRequired(false)),
        new SlashCommandBuilder()
            .setName('bindhwid')
            .setDescription('Bir keye manuel HWID kilitle (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true))
            .addStringOption((o) => o.setName('hwid').setDescription('64 karakter SHA-256 HWID').setRequired(true)),
        new SlashCommandBuilder()
            .setName('ban')
            .setDescription('Bir lisans keyini banla (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true))
            .addStringOption((o) => o.setName('sebep').setDescription('Ban sebebi').setRequired(false))
            .addBooleanOption((o) => o.setName('hwid_ban').setDescription('Bagli HWID kara listeye alinsin mi?').setRequired(false)),
        new SlashCommandBuilder()
            .setName('unban')
            .setDescription('Bir keyin banini kaldir (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true)),
        new SlashCommandBuilder()
            .setName('hwidban')
            .setDescription('Bir bilgisayarin HWIDini kalici kara listeye al (Admin)')
            .addStringOption((o) => o.setName('hwid').setDescription('HWID').setRequired(true))
            .addStringOption((o) => o.setName('sebep').setDescription('Ban sebebi').setRequired(false)),
        new SlashCommandBuilder()
            .setName('unbanhwid')
            .setDescription('HWID kara listesini kaldir (Admin)')
            .addStringOption((o) => o.setName('hwid').setDescription('HWID').setRequired(true)),
        new SlashCommandBuilder()
            .setName('banuser')
            .setDescription('Bir Discord kullanicisinin tum keylerini banla + HWID blacklist (Admin)')
            .addUserOption((o) => o.setName('kullanici').setDescription('Hedef kullanici').setRequired(true))
            .addStringOption((o) => o.setName('sebep').setDescription('Ban sebebi').setRequired(false)),
        new SlashCommandBuilder()
            .setName('deletekey')
            .setDescription('Bir keyi SQLden kalici olarak sil (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true)),
        new SlashCommandBuilder()
            .setName('purgeexpired')
            .setDescription('Suresi dolmus tum keyleri SQLden temizle (Admin)'),
        new SlashCommandBuilder()
            .setName('keyinfo')
            .setDescription('Key durumunu, HWID ve son giris detaylarini goster (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true)),
        new SlashCommandBuilder()
            .setName('listkeys')
            .setDescription('Lisans keylerini sayfali listele (Admin)')
            .addStringOption((o) => o.setName('filtre').setDescription('Durum filtresi').addChoices(
                { name: 'Tumu', value: 'all' },
                { name: 'Aktif', value: 'active' },
                { name: 'Banli', value: 'banned' },
                { name: 'Dondurulmus', value: 'frozen' },
                { name: 'Suresi Dolmus', value: 'expired' },
                { name: 'Lifetime', value: 'lifetime' }
            ).setRequired(false))
            .addIntegerOption((o) => o.setName('sayfa').setDescription('Sayfa numarasi').setMinValue(1).setRequired(false)),
        new SlashCommandBuilder()
            .setName('maintenance')
            .setDescription('Bakim modunu ac veya kapat (sadece Admin tier girebilir) (Admin)')
            .addBooleanOption((o) => o.setName('aktif').setDescription('Acik mi?').setRequired(true))
            .addStringOption((o) => o.setName('sebep').setDescription('Bakim mesaji').setRequired(false)),
        new SlashCommandBuilder()
            .setName('setlogchannel')
            .setDescription('Client giris/ban/HWID ihlali log kanalini ayarla (Admin)')
            .addChannelOption((o) => o.setName('kanal').setDescription('Log metin kanali').addChannelTypes(ChannelType.GuildText).setRequired(true)),
        new SlashCommandBuilder()
            .setName('setuppanel')
            .setDescription('Kanala butonlu Musteri Lisans Paneli kur (Admin)')
            .addChannelOption((o) => o.setName('kanal').setDescription('Panel kanali').addChannelTypes(ChannelType.GuildText).setRequired(true))
            .addRoleOption((o) => o.setName('musteri_rol').setDescription('Key baglayanlara verilecek rol (opsiyonel)').setRequired(false)),
        new SlashCommandBuilder()
            .setName('auditlog')
            .setDescription('SQL denetim ve guvenlik kayitlarini goster (Admin)')
            .addIntegerOption((o) => o.setName('limit').setDescription('Kac kayit (1-25)').setMinValue(1).setMaxValue(25).setRequired(false)),
        new SlashCommandBuilder()
            .setName('stats')
            .setDescription('Lisans + SQL + Kara liste istatistiklerini goster (Admin)'),
        new SlashCommandBuilder()
            .setName('active')
            .setDescription('Su anda aktif olan Polar Client oturumlarini goster (Admin)'),
        new SlashCommandBuilder()
            .setName('kick')
            .setDescription('Aktif bir lisans oturumunu aninda sonlandir (Admin)')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtari').setRequired(true))
            .addStringOption((o) => o.setName('sebep').setDescription('Kapatma sebebi').setRequired(false)),
        new SlashCommandBuilder()
            .setName('redeem')
            .setDescription('Lisans anahtarini Discord hesabina bagla')
            .addStringOption((o) => o.setName('key').setDescription('Lisans anahtarin').setRequired(true)),
        new SlashCommandBuilder()
            .setName('mykey')
            .setDescription('Hesabina bagli keylerin suresini ve HWID durumunu gor')
    ].map((c) => c.toJSON());
}

async function redeemKeyForUser(interaction, rawKey) {
    const key = storage.normalizeKey(rawKey);
    const rec = await storage.getLicense(key);
    if (!rec) {
        return { ok: false, message: 'Gecersiz lisans anahtari.' };
    }
    if (rec.banned) {
        return { ok: false, message: 'Bu key banlanmistir: ' + (rec.banReason || 'Sebep yok') };
    }
    if (rec.discordId && rec.discordId !== interaction.user.id) {
        return { ok: false, message: 'Bu key baska bir Discord hesabina bagli.' };
    }
    rec.discordId = interaction.user.id;
    await storage.saveLicense(rec);
    await storage.appendAuditLog('REDEEM', interaction.user.id, rec.key, 'Kullaniciya baglandi');
    await grantCustomerRoleIfConfigured(interaction.guild, interaction.user.id);
    return {
        ok: true,
        message: `Key hesabina baglandi: \`${rec.key}\`\nTier: **${rec.tier}**\nSure: ${formatExpiry(rec)}`
    };
}

async function buildMyKeysReply(userId) {
    const list = await storage.findLicensesByDiscordId(userId);
    if (!list.length) {
        return 'Hesabina bagli key yok. Eger satin aldiysan `/redeem <key>` veya **Key Aktif Et** butonunu kullan.';
    }
    return list.map((r) => {
        const st = r.banned ? 'BANLI' : (r.frozen ? 'DONDURULMUS' : (r.expiresAt && Date.now() > r.expiresAt ? 'BITTI' : 'AKTIF'));
        const hwidTxt = r.hwid ? `Kilitli (\`${r.hwid.slice(0, 12)}...\`)` : 'Bos (ilk giriste kilitlenir)';
        return `• \`${r.key}\` | **${r.tier}** | **${st}** | HWID: ${hwidTxt} | ${formatExpiry(r)}`;
    }).join('\n');
}

async function handleButtonOrModal(interaction) {
    if (interaction.isButton()) {
        if (interaction.customId === 'tenacity_panel_redeem') {
            const modal = new ModalBuilder()
                .setCustomId('tenacity_modal_redeem')
                .setTitle('Polar Client Lisans Bagla');
            const input = new TextInputBuilder()
                .setCustomId('license_key_input')
                .setLabel('Lisans Anahtari (TEN-XXXX-XXXX-XXXX)')
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
                .setMaxLength(48);
            modal.addComponents(new ActionRowBuilder().addComponents(input));
            return interaction.showModal(modal);
        }
        if (interaction.customId === 'tenacity_panel_mykey') {
            const msg = await buildMyKeysReply(interaction.user.id);
            return interaction.reply({ content: msg, ephemeral: true });
        }
        if (interaction.customId.startsWith('hot_kick_')) {
            if (!hasAdminAccess(interaction)) {
                return interaction.reply({ content: 'Bu buton icin yonetici yetkin yok.', ephemeral: true });
            }
            const targetKey = storage.normalizeKey(interaction.customId.slice('hot_kick_'.length));
            await storage.requestSessionKick(targetKey, 'Yonetici oturumu sonlandirdi.');
            await storage.appendAuditLog('KICK_SESSION', `${interaction.user.tag} (${interaction.user.id})`, targetKey, 'Button kick');
            return interaction.reply({ content: `Oturum sonlandirma sinyali gonderildi: \`${targetKey}\``, ephemeral: true });
        }
    }

    if (interaction.isModalSubmit() && interaction.customId === 'tenacity_modal_redeem') {
        const rawKey = interaction.fields.getTextInputValue('license_key_input');
        const res = await redeemKeyForUser(interaction, rawKey);
        return interaction.reply({ content: res.message, ephemeral: true });
    }
}

async function handleInteraction(interaction) {
    if (interaction.isButton() || interaction.isModalSubmit()) {
        return handleButtonOrModal(interaction);
    }
    if (!interaction.isChatInputCommand()) return;

    const publicCommands = new Set(['redeem', 'mykey']);
    if (!publicCommands.has(interaction.commandName) && !hasAdminAccess(interaction)) {
        return interaction.reply({ content: 'Bu komut icin yonetici yetkin yok.', ephemeral: true });
    }

    const actor = `${interaction.user.tag} (${interaction.user.id})`;

    switch (interaction.commandName) {
        case 'genkey': {
            const durationStr = interaction.options.getString('sure', true);
            const durationMs = parseDurationMs(durationStr);
            if (durationMs === undefined) {
                return interaction.reply({
                    content: 'Gecersiz sure! Ornekler: `30m`, `12h`, `1d`, `7d`, `30d`, `1y`, `lifetime`.',
                    ephemeral: true
                });
            }
            const tier = (interaction.options.getString('tier') || 'VIP').trim();
            const count = interaction.options.getInteger('adet') || 1;
            const targetUser = interaction.options.getUser('kullanici');
            const note = (interaction.options.getString('not') || '').trim();
            const now = Date.now();
            const expiresAt = durationMs === null ? null : now + durationMs;

            const createdKeys = [];
            for (let i = 0; i < count; i++) {
                const key = generateLicenseKey('TEN');
                await storage.saveLicense({
                    key,
                    tier,
                    hwid: null,
                    discordId: targetUser ? targetUser.id : null,
                    createdBy: interaction.user.id,
                    note,
                    createdAt: now,
                    expiresAt,
                    firstUsedAt: null,
                    lastSeenAt: null,
                    useCount: 0,
                    hwidResets: 0,
                    lastIp: '',
                    banned: false,
                    banReason: '',
                    frozen: false,
                    frozenRemainingMs: null
                });
                createdKeys.push(key);
            }

            await storage.appendAuditLog('GENKEY', actor, createdKeys.join(','), `tier=${tier} sure=${durationStr} count=${count}`);

            let dmStatus = '';
            if (targetUser) {
                await grantCustomerRoleIfConfigured(interaction.guild, targetUser.id);
                try {
                    await targetUser.send(
                        `**Polar Client Lisans Anahtarin**\n` +
                        createdKeys.map((k) => `\`${k}\``).join('\n') +
                        `\nTier: **${tier}** | Sure: **${durationStr}**`
                    );
                    dmStatus = `\nKullaniciya DM & rol verildi: <@${targetUser.id}>`;
                } catch (_err) {
                    dmStatus = `\n(<@${targetUser.id}> DM kapali, keyi buradan ilet.)`;
                }
            }

            const embed = new EmbedBuilder()
                .setColor(0x00d15b)
                .setTitle(`Yeni Lisans Olusturuldu (${createdKeys.length} Adet)`)
                .setDescription(createdKeys.map((k) => `\`${k}\``).join('\n') + dmStatus)
                .addFields(
                    { name: 'Tier', value: tier, inline: true },
                    { name: 'Sure', value: durationStr, inline: true },
                    { name: 'Bitis', value: formatExpiry(expiresAt), inline: false }
                )
                .setTimestamp();

            return interaction.reply({ embeds: [embed], ephemeral: true });
        }

        case 'extend': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const durStr = interaction.options.getString('sure', true);
            const durMs = parseDurationMs(durStr);
            if (durMs === undefined) {
                return interaction.reply({ content: 'Gecersiz sure! Ornek: `12h`, `7d`, `30d`, `lifetime`.', ephemeral: true });
            }
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });

            if (durMs === null) {
                rec.expiresAt = null;
                rec.frozenRemainingMs = null;
            } else if (rec.frozen) {
                rec.frozenRemainingMs = (rec.frozenRemainingMs || 0) + durMs;
            } else {
                const base = rec.expiresAt && rec.expiresAt > Date.now() ? rec.expiresAt : Date.now();
                rec.expiresAt = base + durMs;
            }
            await storage.saveLicense(rec);
            await storage.appendAuditLog('EXTEND', actor, rec.key, `added=${durStr}`);
            return interaction.reply({ content: `Sure eklendi: \`${rec.key}\` -> ${formatExpiry(rec)}`, ephemeral: true });
        }

        case 'reduce': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const durStr = interaction.options.getString('sure', true);
            const durMs = parseDurationMs(durStr);
            if (!durMs) {
                return interaction.reply({ content: 'Gecersiz dusurulecek sure! Ornek: `1h`, `1d`, `7d`.', ephemeral: true });
            }
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });
            if (rec.expiresAt === null) {
                return interaction.reply({ content: `\`${rec.key}\` Lifetime; once belirli sureye cek veya sil.`, ephemeral: true });
            }
            if (rec.frozen) {
                rec.frozenRemainingMs = Math.max(60000, (rec.frozenRemainingMs || 0) - durMs);
            } else {
                rec.expiresAt = Math.max(Date.now() + 60000, rec.expiresAt - durMs);
            }
            await storage.saveLicense(rec);
            await storage.appendAuditLog('REDUCE', actor, rec.key, `reduced=${durStr}`);
            return interaction.reply({ content: `Sure dusuruldu: \`${rec.key}\` -> ${formatExpiry(rec)}`, ephemeral: true });
        }

        case 'settier': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const tier = interaction.options.getString('tier', true);
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });
            rec.tier = tier;
            await storage.saveLicense(rec);
            await storage.appendAuditLog('SETTIER', actor, rec.key, `tier=${tier}`);
            return interaction.reply({ content: `Tier guncellendi: \`${rec.key}\` -> **${tier}**`, ephemeral: true });
        }

        case 'freeze': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });
            if (rec.frozen) return interaction.reply({ content: `Key zaten dondurulmus: \`${rec.key}\``, ephemeral: true });
            rec.frozen = true;
            rec.frozenRemainingMs = rec.expiresAt !== null ? Math.max(0, rec.expiresAt - Date.now()) : null;
            await storage.saveLicense(rec);
            await storage.appendAuditLog('FREEZE', actor, rec.key, `remainingMs=${rec.frozenRemainingMs}`);
            return interaction.reply({ content: `Key donduruldu: \`${rec.key}\` -> ${formatExpiry(rec)}`, ephemeral: true });
        }

        case 'unfreeze': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });
            if (!rec.frozen) return interaction.reply({ content: `Key zaten aktif (donmus degil): \`${rec.key}\``, ephemeral: true });
            rec.frozen = false;
            rec.expiresAt = rec.frozenRemainingMs !== null && rec.frozenRemainingMs !== undefined
                ? Date.now() + rec.frozenRemainingMs
                : null;
            rec.frozenRemainingMs = null;
            await storage.saveLicense(rec);
            await storage.appendAuditLog('UNFREEZE', actor, rec.key, 'Resumed');
            return interaction.reply({ content: `Key dondurmasi kaldirildi: \`${rec.key}\` -> ${formatExpiry(rec)}`, ephemeral: true });
        }

        case 'resethwid': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const reason = (interaction.options.getString('sebep') || 'Admin sifirlama').trim();
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });
            const oldHwid = rec.hwid || 'Yok';
            rec.hwid = null;
            rec.hwidResets = (rec.hwidResets || 0) + 1;
            await storage.saveLicense(rec);
            await storage.appendAuditLog('RESET_HWID', actor, rec.key, `old=${oldHwid} reason=${reason}`);
            return interaction.reply({
                content: `HWID sifirlandi: \`${rec.key}\` (Toplam reset: ${rec.hwidResets})\nEski HWID: \`${oldHwid}\``,
                ephemeral: true
            });
        }

        case 'bindhwid': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const hwid = storage.normalizeHwid(interaction.options.getString('hwid', true));
            if (!/^[0-9A-F]{16,128}$/.test(hwid)) {
                return interaction.reply({ content: 'Gecersiz HWID formati (16-128 hex).', ephemeral: true });
            }
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });
            rec.hwid = hwid;
            await storage.saveLicense(rec);
            await storage.appendAuditLog('BIND_HWID', actor, rec.key, `hwid=${hwid}`);
            return interaction.reply({ content: `HWID kilitlendi: \`${rec.key}\` -> \`${hwid}\``, ephemeral: true });
        }

        case 'ban': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const reason = (interaction.options.getString('sebep') || 'Kural ihlali').trim();
            const alsoHwid = Boolean(interaction.options.getBoolean('hwid_ban'));
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });
            rec.banned = true;
            rec.banReason = reason;
            await storage.saveLicense(rec);
            let extra = '';
            if (alsoHwid && rec.hwid) {
                await storage.banHwid(rec.hwid, reason, interaction.user.id);
                extra = `\nCihaz HWID de kara listeye alindi: \`${rec.hwid}\``;
            }
            await storage.appendAuditLog('BAN_KEY', actor, rec.key, `reason=${reason} hwidBan=${alsoHwid}`);
            return interaction.reply({ content: `Banlandi: \`${rec.key}\` (${reason})${extra}`, ephemeral: true });
        }

        case 'unban': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });
            rec.banned = false;
            rec.banReason = '';
            await storage.saveLicense(rec);
            await storage.appendAuditLog('UNBAN_KEY', actor, rec.key, '');
            return interaction.reply({ content: `Ban kaldirildi: \`${rec.key}\``, ephemeral: true });
        }

        case 'hwidban': {
            const hwid = storage.normalizeHwid(interaction.options.getString('hwid', true));
            const reason = (interaction.options.getString('sebep') || 'Kara liste').trim();
            if (!/^[0-9A-F]{16,128}$/.test(hwid)) {
                return interaction.reply({ content: 'Gecersiz HWID formati.', ephemeral: true });
            }
            await storage.banHwid(hwid, reason, interaction.user.id);
            await storage.appendAuditLog('BAN_HWID', actor, hwid, reason);
            return interaction.reply({ content: `HWID kara listeye eklendi: \`${hwid}\` (${reason})`, ephemeral: true });
        }

        case 'unbanhwid': {
            const hwid = storage.normalizeHwid(interaction.options.getString('hwid', true));
            const removed = await storage.unbanHwid(hwid);
            await storage.appendAuditLog('UNBAN_HWID', actor, hwid, `removed=${removed}`);
            return interaction.reply({
                content: removed ? `HWID kara listeden kaldirildi: \`${hwid}\`` : `HWID kara listede bulunamadi: \`${hwid}\``,
                ephemeral: true
            });
        }

        case 'banuser': {
            const target = interaction.options.getUser('kullanici', true);
            const reason = (interaction.options.getString('sebep') || 'Kullanici banlandi').trim();
            const keys = await storage.findLicensesByDiscordId(target.id);
            if (!keys.length) {
                return interaction.reply({ content: `<@${target.id}> hesabina bagli key yok.`, ephemeral: true });
            }
            let hwidCount = 0;
            for (const rec of keys) {
                rec.banned = true;
                rec.banReason = reason;
                await storage.saveLicense(rec);
                if (rec.hwid) {
                    await storage.banHwid(rec.hwid, reason, interaction.user.id);
                    hwidCount++;
                }
            }
            await storage.appendAuditLog('BAN_USER', actor, target.id, `keys=${keys.length} hwids=${hwidCount} reason=${reason}`);
            return interaction.reply({
                content: `<@${target.id}> kullanicisinin **${keys.length}** keyi banlandi ve **${hwidCount}** HWID kara listeye alindi. (${reason})`,
                ephemeral: true
            });
        }

        case 'deletekey': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const removed = await storage.deleteLicense(key);
            if (removed) await storage.appendAuditLog('DELETE_KEY', actor, key, '');
            return interaction.reply({
                content: removed ? `Key silindi: \`${key}\`` : `Key bulunamadi: \`${key}\``,
                ephemeral: true
            });
        }

        case 'purgeexpired': {
            const count = await storage.purgeExpiredLicenses();
            await storage.appendAuditLog('PURGE_EXPIRED', actor, 'db', `removed=${count}`);
            return interaction.reply({ content: `Suresi dolmus **${count}** key temizlendi.`, ephemeral: true });
        }

        case 'keyinfo': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });
            const status = rec.banned
                ? `BANLI (${rec.banReason || 'Sebep yok'})`
                : (rec.frozen ? 'DONDURULMUS' : (rec.expiresAt !== null && Date.now() > rec.expiresAt ? 'SURESI DOLMUS' : 'AKTIF'));

            const embed = new EmbedBuilder()
                .setColor(rec.banned ? 0xff4444 : (rec.frozen ? 0x00bcd4 : 0x4ea1ff))
                .setTitle(`Key Bilgisi: ${rec.key}`)
                .addFields(
                    { name: 'Durum', value: status, inline: true },
                    { name: 'Tier', value: rec.tier, inline: true },
                    { name: 'Giris / Reset', value: `${rec.useCount || 0} / ${rec.hwidResets || 0}`, inline: true },
                    { name: 'HWID', value: rec.hwid ? `\`${rec.hwid}\`` : 'Kilitlenmemis', inline: false },
                    { name: 'Sahip', value: rec.discordId ? `<@${rec.discordId}>` : 'Atanmamis', inline: true },
                    { name: 'Bitis / Kalan', value: formatExpiry(rec), inline: false }
                )
                .setTimestamp(rec.createdAt);
            if (rec.note) embed.addFields({ name: 'Not', value: rec.note, inline: false });
            return interaction.reply({ embeds: [embed], ephemeral: true });
        }

        case 'listkeys': {
            const filter = interaction.options.getString('filtre') || 'all';
            const page = interaction.options.getInteger('sayfa') || 1;
            const now = Date.now();
            const all = await storage.listAllLicenses();
            const filtered = all.filter((r) => {
                if (filter === 'banned') return r.banned;
                if (filter === 'frozen') return !r.banned && r.frozen;
                if (filter === 'expired') return !r.banned && !r.frozen && r.expiresAt !== null && now > r.expiresAt;
                if (filter === 'lifetime') return !r.banned && !r.frozen && r.expiresAt === null;
                if (filter === 'active') return !r.banned && !r.frozen && (r.expiresAt === null || now <= r.expiresAt);
                return true;
            });
            const pageSize = 10;
            const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
            const curPage = Math.min(page, totalPages);
            const slice = filtered.slice((curPage - 1) * pageSize, curPage * pageSize);

            const body = slice.length
                ? slice.map((r) => {
                    const st = r.banned ? 'BAN' : (r.frozen ? 'DONUK' : (r.expiresAt && now > r.expiresAt ? 'BITTI' : 'OK'));
                    const owner = r.discordId ? `<@${r.discordId}>` : '-';
                    return `\`${r.key}\` | **${r.tier}** | ${st} | ${owner}`;
                }).join('\n')
                : 'Kayit yok.';

            const embed = new EmbedBuilder()
                .setColor(0x4ea1ff)
                .setTitle(`Key Listesi (${filter}) - Sayfa ${curPage}/${totalPages}`)
                .setDescription(body)
                .setFooter({ text: `Toplam ${filtered.length} kayit` });
            return interaction.reply({ embeds: [embed], ephemeral: true });
        }

        case 'maintenance': {
            const active = interaction.options.getBoolean('aktif', true);
            const reason = (interaction.options.getString('sebep') || 'Guncelleme / Bakim calismasi').trim();
            await storage.setSetting('maintenance_mode', active ? '1' : '0');
            await storage.setSetting('maintenance_reason', reason);
            await storage.appendAuditLog('MAINTENANCE', actor, active ? 'ON' : 'OFF', reason);
            return interaction.reply({
                content: active
                    ? `Bakim modu **ACILDI** (${reason}). Sadece \`Admin\`/\`Staff\` tier keyler girebilir.`
                    : 'Bakim modu **KAPATILDI**. Tum aktif keyler girebilir.',
                ephemeral: true
            });
        }

        case 'setlogchannel': {
            const ch = interaction.options.getChannel('kanal', true);
            await storage.setSetting('log_channel_id', ch.id);
            await storage.appendAuditLog('SET_LOG_CHANNEL', actor, ch.id, '');
            return interaction.reply({ content: `Client log kanali ayarlandi: <#${ch.id}>`, ephemeral: true });
        }

        case 'setuppanel': {
            const ch = interaction.options.getChannel('kanal', true);
            const role = interaction.options.getRole('musteri_rol');
            if (role) {
                await storage.setSetting('customer_role_id', role.id);
            }
            const panelEmbed = new EmbedBuilder()
                .setColor(0xff4d2d)
                .setTitle('Polar Client - Lisans & HWID Paneli')
                .setDescription(
                    'Asagidaki butonlarla lisans anahtarini Discord hesabina baglayabilir,\n' +
                    'kalan sureni ve HWID kilit durumunu aninda gorebilirsin.\n\n' +
                    '• **Key Aktif Et:** Satin aldigin keyi hesabina bagla\n' +
                    '• **Keylerim & Sure:** Aktif lisansini ve HWID bilgisini kontrol et'
                )
                .setFooter({ text: 'Polar Client Auth System' });

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('tenacity_panel_redeem')
                    .setLabel('Key Aktif Et')
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId('tenacity_panel_mykey')
                    .setLabel('Keylerim & Sure')
                    .setStyle(ButtonStyle.Primary)
            );
            await ch.send({ embeds: [panelEmbed], components: [row] });
            return interaction.reply({
                content: `Panel gonderildi: <#${ch.id}>` + (role ? ` (Musteri rolu: <@&${role.id}>)` : ''),
                ephemeral: true
            });
        }

        case 'auditlog': {
            const lim = interaction.options.getInteger('limit') || 12;
            const rows = await storage.getRecentAuditLogs(lim);
            if (!rows.length) {
                return interaction.reply({ content: 'Henuz denetim kaydi yok.', ephemeral: true });
            }
            const lines = rows.map((r) => {
                const ts = Math.floor(Number(r.created_at) / 1000);
                return `<t:${ts}:t> **${r.action}** | \`${r.target}\` | ${r.details || '-'}`;
            }).join('\n');
            const embed = new EmbedBuilder()
                .setColor(0x9b59b6)
                .setTitle(`Son ${rows.length} SQL Denetim Kaydi`)
                .setDescription(lines.slice(0, 4000));
            return interaction.reply({ embeds: [embed], ephemeral: true });
        }

        case 'stats': {
            const s = await storage.getStats();
            const maint = (await storage.getSetting('maintenance_mode', '0')) === '1' ? 'ACIK' : 'KAPALI';
            const embed = new EmbedBuilder()
                .setColor(0xff4d2d)
                .setTitle('Polar Client Lisans & SQL Istatistikleri')
                .addFields(
                    { name: 'Toplam Key', value: String(s.total), inline: true },
                    { name: 'Aktif', value: String(s.active), inline: true },
                    { name: 'HWID Kilitli', value: String(s.bound), inline: true },
                    { name: 'Lifetime', value: String(s.lifetime), inline: true },
                    { name: 'Dondurulmus', value: String(s.frozen), inline: true },
                    { name: 'Suresi Dolmus', value: String(s.expired), inline: true },
                    { name: 'Banli Key', value: String(s.banned), inline: true },
                    { name: 'Kara Liste HWID', value: String(s.blacklistedHwids), inline: true },
                    { name: '24s Aktif / Toplam Giris', value: `${s.active24h} / ${s.totalUses}`, inline: true }
                )
                .setFooter({ text: `DB: ${storage.getStorageMode().toUpperCase()} | Bakim: ${maint}` });
            return interaction.reply({ embeds: [embed], ephemeral: true });
        }

        case 'active': {
            const sessions = await storage.listActiveSessions(90000);
            if (!sessions.length) {
                return interaction.reply({ content: 'Su anda aktif lisans oturumu yok.', ephemeral: true });
            }
            const top = sessions.slice(0, 10);
            const lines = top.map((s) => {
                const owner = s.discord_id ? `<@${s.discord_id}>` : '-';
                const mcTxt = s.mc_name ? `\`${s.mc_name}\`` : '-';
                const ts = Math.floor(Number(s.last_heartbeat) / 1000);
                return `• \`${s.license_key}\` | **${s.tier || 'VIP'}** | ${owner} | MC: ${mcTxt} | <t:${ts}:R>`;
            }).join('\n');

            const embed = new EmbedBuilder()
                .setColor(0xff4d2d)
                .setTitle(`Aktif Polar Client Oturumlari (${sessions.length})`)
                .setDescription(lines);

            const rows = [];
            let curRow = new ActionRowBuilder();
            for (const s of top.slice(0, 5)) {
                curRow.addComponents(
                    new ButtonBuilder()
                        .setCustomId(`hot_kick_${s.license_key}`)
                        .setLabel(`Kapat: ${s.license_key.slice(0, 12)}`)
                        .setStyle(ButtonStyle.Danger)
                );
            }
            if (curRow.components.length) rows.push(curRow);
            return interaction.reply({ embeds: [embed], components: rows, ephemeral: true });
        }

        case 'kick': {
            const key = storage.normalizeKey(interaction.options.getString('key', true));
            const reason = (interaction.options.getString('sebep') || 'Yonetici tarafindan kapatildi.').trim();
            const rec = await storage.getLicense(key);
            if (!rec) return interaction.reply({ content: `Key bulunamadi: \`${key}\``, ephemeral: true });
            await storage.requestSessionKick(key, reason);
            await storage.appendAuditLog('KICK_SESSION', actor, key, reason);
            return interaction.reply({ content: `Oturum kapatma komutu kuyruga alindi: \`${key}\` (${reason})`, ephemeral: true });
        }

        case 'redeem': {
            const key = interaction.options.getString('key', true);
            const res = await redeemKeyForUser(interaction, key);
            return interaction.reply({ content: res.message, ephemeral: true });
        }

        case 'mykey': {
            const msg = await buildMyKeysReply(interaction.user.id);
            return interaction.reply({ content: msg, ephemeral: true });
        }

        default:
            return interaction.reply({ content: 'Bilinmeyen komut.', ephemeral: true });
    }
}

async function startDiscordBot() {
    const token = (process.env.DISCORD_TOKEN || '').trim();
    let clientId = (process.env.DISCORD_CLIENT_ID || '').trim();
    const guildId = (process.env.DISCORD_GUILD_ID || '').trim();

    if (!token) {
        console.log('[DiscordBot] DISCORD_TOKEN yok; sadece HTTP Auth API aktif.');
        return null;
    }

    const client = new Client({ intents: [GatewayIntentBits.Guilds] });
    activeClient = client;

    client.once('ready', async () => {
        if (!clientId && client.user) {
            clientId = client.user.id;
        }
        console.log(`[DiscordBot] Giris yapildi: ${client.user.tag} (id=${clientId})`);
        try {
            const rest = new REST({ version: '10' }).setToken(token);
            const commands = buildCommands();
            if (guildId) {
                await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
                console.log(`[DiscordBot] ${commands.length} slash komutu guild (${guildId}) uzerine kaydedildi.`);
            } else {
                await rest.put(Routes.applicationCommands(clientId), { body: commands });
                console.log(`[DiscordBot] ${commands.length} global slash komutu kaydedildi.`);
            }
        } catch (err) {
            console.error('[DiscordBot] Komut kayit hatasi:', err);
        }
    });

    client.on('interactionCreate', (interaction) => {
        handleInteraction(interaction).catch((err) => {
            console.error('[DiscordBot] Interaction hatasi:', err);
            if (!interaction.replied && !interaction.deferred) {
                interaction.reply({ content: 'Islem sirasinda hata olustu.', ephemeral: true }).catch(() => {});
            }
        });
    });

    await client.login(token);
    return client;
}

module.exports = {
    startDiscordBot,
    sendAuthLogEmbed,
    generateLicenseKey,
    parseDurationMs,
    buildCommands
};
