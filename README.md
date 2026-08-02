# USSR Stock Exchange Discord Statistics Bot

This bot keeps the website's market engine fed with live Discord server statistics.

Every 15 seconds it sends:

- `membersOnline`
- `membersOffline`
- `joins`
- `leaves`
- `boosts`
- `messagesSent`

to:

```text
POST https://ussr-stock-api.batuhanylz2009.workers.dev/api/internal/server-statistics
```

The Cloudflare Worker uses that data for automatic stock movement.

## Required Discord Bot Settings

In Discord Developer Portal, open your application, then go to **Bot** and enable:

- Server Members Intent
- Presence Intent

Message Content Intent is not required because the bot only counts messages. It does not read message text.

The bot must be invited to the USSR server.

## Required Environment Variables

Set these in Render or your hosting service:

```env
DISCORD_BOT_TOKEN=your_discord_bot_token
GUILD_ID=605950584859918337
API_BASE_URL=https://ussr-stock-api.batuhanylz2009.workers.dev
STATS_SECRET=the_same_secret_from_your_cloudflare_worker
SEND_INTERVAL_MS=15000
LOG_PAYLOADS=false
```

`STATS_SECRET` must match the encrypted `STATS_SECRET` variable in your Cloudflare Worker.

Do not put the Discord bot token or statistics secret in the public website.

## Render Free Setup

1. Put this folder in a GitHub repository.
2. Open Render.
3. Create a new **Web Service**.
4. Connect the GitHub repository.
5. Use these settings:

```text
Environment: Node
Build Command: npm install
Start Command: npm start
Health Check Path: /health
```

6. Add the environment variables listed above.
7. Deploy.

After it starts, open:

```text
https://YOUR-RENDER-SERVICE.onrender.com/health
```

Healthy output looks like:

```json
{
  "ok": true,
  "ready": true,
  "lastSuccessAt": "2026-08-02T12:00:00.000Z",
  "lastErrorAt": null,
  "lastError": null
}
```

You can also open:

```text
https://YOUR-RENDER-SERVICE.onrender.com/stats
```

to see the last sent payload and current 15-second counters.

## How The Counters Work

`membersOnline` and `membersOffline` are a live snapshot.

`joins`, `leaves`, `boosts`, and `messagesSent` are counted for the current 15-second window. After the bot successfully sends them to the Worker, those counters reset to zero.

That is intentional. The stock formula needs fresh activity data, not all-time totals.

## Local Test

Install dependencies:

```bash
npm install
```

Start the bot:

```bash
npm start
```

Check syntax only:

```bash
npm run check
```
