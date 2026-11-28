# GROUP GUARDIAN — WhatsApp Group Moderation Bot (DEMO)

**Automate • Protect • Manage**

Rule-based WhatsApp group moderation bot for the existing group **"Online Earning BD"** (DEMO data only in this build). Budget ৳0. Stack: Node.js + Express + SQLite + Baileys (disabled) + self-contained dark dashboard.

## ⚠️ Hard limits (never break these)

- **NO WhatsApp connection, NO QR code, NO session creation, NO account login, NO deploy, NO activation, NO spending.**
- WhatsApp connection is **DISABLED by default** (`ENABLE_WHATSAPP=false`). Baileys is lazily required only inside `src/baileysClient.js` and refuses to connect unless `ENABLE_WHATSAPP` is exactly `"true"` — which requires the owner's explicit approval.
- **NO real group members' data.** All data is SIMULATED / DEMO (fake members like "Demo Member 01", fake JIDs like `demo-member-01@demo.local`). Never touch the real "Online Earning BD" group.
- Project name is **GROUP GUARDIAN only** — no NEXORA AI / NEXORA / ChatGPT / OpenAI branding anywhere.
- **Group calls cannot be controlled** by any integration — this is not implemented or claimed.
- 3rd-warning removal is **AUTO by default** — the bot itself removes the member on warning 3/3 (user order 2026-11-27). Manual admin removal is the fallback when the dashboard toggle `auto_remove_on_3rd_warning` is OFF.
- **Bad-words filter** — a configurable banned-words list (English + Bengali + Banglish, stored in settings, editable from the dashboard) blocks abusive words for regular members; admins exempt. A bad word earns a warning on the same 1/3 → 2/3 → 3/3 ladder.
- Group admins and bot admins are **separate levels**.

## Features

- **Link protection** — plain / referral / suspicious-promo links blocked for regular members; admins exempt.
- **Media protection** — per-type allow/block (image, video, audio, voice, document, sticker, gif); admins exempt.
- **Spam protection** — repeated messages, flooding, duplicate links, sticker/media spam.
- **3-warning system** — exactly 1/3 → 2/3 → 3/3, persisted in SQLite (survives bot/server restarts).
- **Welcome messages** on simulated join; group rules; admin commands with authorization (regular members rejected).
- **Dashboard** — single-page dark premium UI, 18 sections, all data from the REST API, "DEMO DATA" label on every page, self-contained (no external CDN).
- **REST API** — `GET /api/status`, `/api/members`, `/api/warnings`, `/api/logs`, `/api/settings` (GET+POST), `/api/stats`, `/api/admins`, `POST /api/warnings/reset`, `POST /api/warnings/:id/remove`, `GET /api/health` (+ `/api/banned`, `/api/removed`, `/api/welcome`).

## Project structure

```
project/
├── package.json            # scripts: start, test, seed
├── .env.example            # no real secrets
├── .gitignore
├── README.md
├── src/
│   ├── config.js           # env vars, ENABLE_WHATSAPP flag (default false)
│   ├── schema.sql          # 15 tables
│   ├── db.js               # SQLite layer (better-sqlite3, fallback node:sqlite)
│   ├── seedData.js         # DEMO seed data (fake only)
│   ├── moderation.js       # link / media / spam engine
│   ├── warnings.js         # 1/3 → 2/3 → 3/3 logic
│   ├── admin.js            # admin auth (scrypt hashed passwords), welcome
│   ├── logger.js           # activity + system-error logging
│   ├── baileysClient.js    # Baileys wrapper — DISABLED behind the flag
│   └── server.js           # Express server + REST API + dashboard
├── public/index.html       # dashboard (18 sections)
└── scripts/
    ├── seed.js             # node scripts/seed.js
    └── run-tests.js        # node scripts/run-tests.js (20 scenarios, no WhatsApp)
```

## How to run

```bash
cd project
npm install
npm run seed   # optional: creates data/group-guardian-demo.db with DEMO data
npm start      # dashboard at http://127.0.0.1:3000
npm test       # 20 simulated scenarios (no WhatsApp connection)
```

Environment: `PORT` (default 3000), `HOST` (default 127.0.0.1), `DB_PATH`, `ENABLE_WHATSAPP` (default `false`), `GROUP_JID` (the `@g.us` JID of the group to moderate).

## Live connection (Baileys)

- With `ENABLE_WHATSAPP=true` the server connects on startup (SQLite auth state in table `wa_auth_state`, so the session survives restarts on a persistent disk).
- **QR as an image:** `GET /api/whatsapp/qr` returns the current QR as a 400×400 PNG (in-memory only, never logged). Each QR is valid ~2 min; reload for a fresh one. Scan it with the bot number's WhatsApp → Linked Devices → Link a Device.
- **Pairing code:** `POST /api/whatsapp/pairing` with `{ "phoneNumber": "<digits, e.g. 8801XXXXXXXXX>" }` returns an 8-char code to type into WhatsApp → Linked Devices → Link a Device → "Link with phone number instead".
- **Status:** `GET /api/status` → `whatsapp: { connected, disabled, lastQrAt, botJid, reason }`.
- **Hosting (live):** Render Starter ($7/mo), Singapore — https://group-guardian-z44n.onrender.com. Kerit migration planned (29 Nov 2026).

## Test report

See `../files/GROUP-GUARDIAN-Test-Report.md` for the 20-scenario results (Bengali + English).
