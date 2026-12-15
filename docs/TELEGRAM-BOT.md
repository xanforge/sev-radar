# SEV Radar — Telegram bot setup

The scheduler posts Grade A/B alerts and outcome results to Telegram
through a bot you own. Until this is set up, the scheduler runs in
dry-run mode: it scans live, dedupes, tracks outcomes and prints
previews, but sends nothing.

**Never paste the bot token into chat, code, or git.** It lives only
in `.env` on this machine (gitignored).

## 1. Create the bot (2 minutes, on your phone)

1. Open Telegram, search **@BotFather**, tap Start.
2. Send `/newbot`.
3. Name: `SEV Radar` (display name, can change later).
4. Username: must end in `bot`, e.g. `BlxkheartedSEVRadarBot`
   (pick whatever is available).
5. BotFather replies with a token like `123456789:AA...`. Copy it —
   you will paste it into `.env` in step 3, nowhere else.
6. Optional polish in BotFather: `/setdescription`
   ("SEV storyline/CRT/engulfing/QM-SNRC alerts. Education only — not
   financial advice."), `/setuserpic` with the BX logo.

## 2. Add the bot to the proof group

1. Open the public group **t.me/BlxkheartedSEV**.
2. Group info → Administrators → Add Admin → pick your new bot.
   It only needs "Post messages" (and pin, if you want alerts pinned).
3. Post any message in the group so the bot can see the chat.

Chat ID options:
- Public group: `SEV_TELEGRAM_CHAT_ID=@BlxkheartedSEV` works for the
  Bot API when the bot is a member/admin of the public group.
- Numeric ID (more robust): add **@userinfobot** or check
  `https://api.telegram.org/bot<TOKEN>/getUpdates` after posting in
  the group, and use the negative `-100...` chat id from the response.
  Do this in your own browser; do not share the token URL with anyone.

## 3. Put credentials in .env (on this machine only)

```bash
cd sev-radar
cp .env.example .env
# edit .env and fill in:
#   SEV_TELEGRAM_BOT_TOKEN=<token from BotFather>
#   SEV_TELEGRAM_CHAT_ID=@BlxkheartedSEV
chmod 600 .env
```

`.env` is gitignored. The scheduler loads it automatically; real
environment variables override it.

## 4. Test, then schedule

```bash
# dry-run first: live scan, previews only, nothing sent
python3 scanner/scheduler.py --once

# live: alerts + outcome results post to the group
python3 scanner/scheduler.py --once --telegram
```

Cron (every 15 minutes) — or ask Muse to create a scheduled job
instead, which is easier to pause/audit:

```cron
*/15 * * * * cd sev-radar && python3 scanner/scheduler.py --once --telegram >> state/scheduler.log 2>&1
```

## What gets posted

- Grade A/B setup only: bias method, reasons, QM/SNRC1 entry, SL,
  DOL/TP, RR, invalidation, disclaimer. One alert per setup
  (48h dedupe), updates are outcome posts, not re-alerts.
- Outcome posts: triggered, DOL hit, SL hit, expired — win or lose.
  SL+TP in the same candle counts as SL first (conservative).
- Nothing for no-storyline markets. Silence is a feature.

## Safety

- The bot can only post where you add it. It has no access to your
  Telegram account, chats, or wallet.
- If the token ever leaks: BotFather → `/revoke` → new token →
  update `.env`. Old token dies instantly.
- Education only — not financial advice — is printed on every alert.
