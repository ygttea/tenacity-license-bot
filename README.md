# Tenacity Discord Bot + SQLite/PostgreSQL + HWID Auth Server (Render.com)

VDS'siz **Render.com (onrender)** üzerinde 7/24 çalışan gelişmiş lisans botu + SQL veritabanı + HWID Auth sunucusu.

## Hazır Bilgiler (.env & Render)
`license-server/.env` dosyasına senin verdiğin bilgiler işlenmiştir (`.gitignore` ile korunur, Render'a yüklerken aynılarını Render **Environment Variables** bölümüne ekle):
- `DISCORD_CLIENT_ID` = `1584957713698398371`
- `DISCORD_GUILD_ID` = `1584957556919377942`
- `OWNER_IDS` = `1265282324543701043`
- `DISCORD_TOKEN` = Bot tokenin
- `RESPONSE_SIGNING_SECRET` = `TenacityAuthSecret_ChangeMe_91xK!2026`
- `DATABASE_URL` = (Boş bırakılırsa otomatik **SQLite** `data/tenacity_licenses.sqlite` kullanır; Render Free planda restart/redeploy sonrası keylerin silinmemesi için **neon.tech** / **supabase.com** ücretsiz PostgreSQL URL'i girmen önerilir!)

## Render.com (onrender) Kurulumu
1. `license-server` klasörünü **Private** bir GitHub reposuna at (veya repo içinde tutup Root Directory'i `license-server` seç).
2. [dashboard.render.com](https://dashboard.render.com) -> **New +** -> **Web Service** -> `Free` plan (`npm install` / `npm start`).
3. **Environment Variables** kısmına `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`, `OWNER_IDS`, `RESPONSE_SIGNING_SECRET`, ve kalıcı SQL için `DATABASE_URL` (Neon/Supabase Postgres) ekle.
4. `cron-job.org` üzerinden `https://<senin-app>.onrender.com/api/health` adresini **5-10 dk'da bir** pingle -> Bot 7/24 uyumaz.
5. Render deploy edilince çıkan `https://<senin-app>.onrender.com` linkini [LicenseManager.java](../src/main/java/dev/tenacity/license/LicenseManager.java) içindeki `DEFAULT_SERVER_URL` satırına yazıp `.\build.cmd` al (veya `gonderceklerin` yanında `license_server.json` bırak).

## 24 Adet Discord Slash Komutu & Panel
- `/genkey` — `30m`, `12h`, `1d`, `7d`, `30d`, `1y`, `lifetime` süre + Tier (`VIP/Premium/Beta/Partner/Admin`) + Adet (1-20) + Kullanıcıya otomatik DM & rol
- `/extend` & `/reduce` — Mevcut keye süre ekleme / düşürme
- `/settier` — Tier değiştirme
- `/freeze` & `/unfreeze` — Keyi kalan süresiyle dondurma / devam ettirme
- `/resethwid` & `/bindhwid` — HWID kilidi sıfırlama / manuel kilitleme
- `/ban`, `/unban` — Key banlama (opsiyonel HWID ban ile) / ban kaldırma
- `/hwidban`, `/unbanhwid` — Cihazın HWID'ini kalıcı kara listeye alma / kaldırma
- `/banuser` — Kullanıcının tüm keylerini + HWID'lerini tek komutta banlama
- `/deletekey`, `/purgeexpired` — Key silme / süresi dolmuşları toplu temizleme
- `/keyinfo`, `/listkeys`, `/stats`, `/auditlog` — Detay, sayfalı filtre, istatistik, SQL denetim kaydı
- `/maintenance` — Bakım modu (`Admin`/`Staff` hariç herkesi bekletir)
- `/setlogchannel` — Client girişleri + HWID ihlalleri + kara liste uyarılarını anlık log kanalına düşürür
- `/setuppanel` — Kanala butonlu **Key Aktif Et** + **Keylerim & Sure** müşteri paneli kurar
- `/redeem` & `/mykey` — Müşteri key bağlama ve kontrol komutları
