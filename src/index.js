import http from "node:http";
import {
  ActivityType,
  Client,
  GatewayIntentBits,
  Partials
} from "discord.js";

const CONFIG = {
  discordToken: requiredEnv("DISCORD_BOT_TOKEN"),
  guildId: requiredEnv("GUILD_ID"),
  apiBaseUrl: cleanBaseUrl(requiredEnv("API_BASE_URL")),
  statsSecret: requiredEnv("STATS_SECRET"),
  sendIntervalMs: positiveInteger(process.env.SEND_INTERVAL_MS, 15_000),
  port: positiveInteger(process.env.PORT, 3000),
  logPayloads: parseBoolean(process.env.LOG_PAYLOADS, false)
};

const counters = {
  joins: 0,
  leaves: 0,
  boosts: 0,
  messagesSent: 0
};

const runtime = {
  startedAt: new Date(),
  readyAt: null,
  lastSendAt: null,
  lastSuccessAt: null,
  lastErrorAt: null,
  lastError: null,
  sendCount: 0,
  failedSendCount: 0,
  lastPayload: null,
  lastApiResponse: null
};

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildPresences
  ],
  partials: [Partials.GuildMember]
});

client.once("ready", async () => {
  runtime.readyAt = new Date();
  console.log(`Logged in as ${client.user.tag}`);
  await refreshGuildSnapshot();
  sendStatistics("startup").catch((error) => {
    noteSendFailure(error);
  });
  setInterval(() => {
    sendStatistics("interval").catch((error) => {
      noteSendFailure(error);
    });
  }, CONFIG.sendIntervalMs);
  setInterval(refreshGuildSnapshot, 60_000);
  updateBotPresence();
  setInterval(updateBotPresence, 5 * 60_000);
});

client.on("guildMemberAdd", (member) => {
  if (member.guild.id === CONFIG.guildId) {
    counters.joins += 1;
  }
});

client.on("guildMemberRemove", (member) => {
  if (member.guild.id === CONFIG.guildId) {
    counters.leaves += 1;
  }
});

client.on("guildMemberUpdate", (oldMember, newMember) => {
  if (newMember.guild.id !== CONFIG.guildId) {
    return;
  }
  const wasBoosting = Boolean(oldMember.premiumSince);
  const isBoosting = Boolean(newMember.premiumSince);
  if (!wasBoosting && isBoosting) {
    counters.boosts += 1;
  }
});

client.on("messageCreate", (message) => {
  if (!message.guild || message.guild.id !== CONFIG.guildId || message.author.bot) {
    return;
  }
  counters.messagesSent += 1;
});

client.on("error", (error) => {
  console.error("Discord client error:", error);
});

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled rejection:", reason);
});

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

startHealthServer();
client.login(CONFIG.discordToken);

async function sendStatistics(reason) {
  const guild = await getGuild();
  const snapshot = getGuildStatistics(guild);
  const payload = {
    membersOnline: snapshot.membersOnline,
    membersOffline: snapshot.membersOffline,
    joins: counters.joins,
    leaves: counters.leaves,
    boosts: counters.boosts,
    messagesSent: counters.messagesSent
  };

  runtime.lastSendAt = new Date();
  runtime.lastPayload = payload;

  const response = await fetch(`${CONFIG.apiBaseUrl}/api/internal/server-statistics`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Stats-Secret": CONFIG.statsSecret,
      "User-Agent": "ussr-stock-statistics-bot/1.0"
    },
    body: JSON.stringify(payload)
  });

  const responseText = await response.text();
  let responseBody = null;
  try {
    responseBody = responseText ? JSON.parse(responseText) : null;
  } catch {
    responseBody = responseText;
  }

  runtime.lastApiResponse = responseBody;
  if (!response.ok) {
    throw new Error(`State API rejected statistics (${response.status}): ${responseText}`);
  }

  resetIntervalCounters();
  runtime.sendCount += 1;
  runtime.lastSuccessAt = new Date();
  runtime.lastError = null;
  runtime.lastErrorAt = null;

  if (CONFIG.logPayloads) {
    console.log(`[${reason}] Sent statistics`, payload);
  } else {
    console.log(
      `[${reason}] Sent stats: online=${payload.membersOnline}, offline=${payload.membersOffline}, ` +
      `joins=${payload.joins}, leaves=${payload.leaves}, boosts=${payload.boosts}, messages=${payload.messagesSent}`
    );
  }
}

function getGuildStatistics(guild) {
  const memberCount = Math.max(0, Number(guild.memberCount) || 0);
  const onlineStatuses = new Set(["online", "idle", "dnd"]);
  let membersOnline = 0;

  for (const presence of guild.presences.cache.values()) {
    if (onlineStatuses.has(presence.status)) {
      membersOnline += 1;
    }
  }

  membersOnline = Math.min(memberCount, membersOnline);
  const membersOffline = Math.max(0, memberCount - membersOnline);
  return { membersOnline, membersOffline };
}

async function refreshGuildSnapshot() {
  try {
    const guild = await getGuild();
    await guild.fetch();
  } catch (error) {
    console.warn("Could not refresh guild snapshot:", error.message);
  }
}

async function getGuild() {
  const cached = client.guilds.cache.get(CONFIG.guildId);
  if (cached) {
    return cached;
  }
  return client.guilds.fetch(CONFIG.guildId);
}

function resetIntervalCounters() {
  counters.joins = 0;
  counters.leaves = 0;
  counters.boosts = 0;
  counters.messagesSent = 0;
}

function noteSendFailure(error) {
  runtime.failedSendCount += 1;
  runtime.lastErrorAt = new Date();
  runtime.lastError = error && error.message ? error.message : String(error);
  console.error("Failed to send statistics:", error);
}

function updateBotPresence() {
  if (!client.user) {
    return;
  }
  client.user.setActivity("State market statistics", {
    type: ActivityType.Watching
  }).catch((error) => {
    console.warn("Could not set bot activity:", error.message);
  });
}

function startHealthServer() {
  const server = http.createServer((request, response) => {
    if (request.url === "/health") {
      const healthy = Boolean(runtime.readyAt && !runtime.lastError);
      return sendJson(response, healthy ? 200 : 503, {
        ok: healthy,
        ready: Boolean(runtime.readyAt),
        lastSuccessAt: iso(runtime.lastSuccessAt),
        lastErrorAt: iso(runtime.lastErrorAt),
        lastError: runtime.lastError
      });
    }

    if (request.url === "/stats") {
      return sendJson(response, 200, publicStatus());
    }

    return sendJson(response, 200, {
      service: "USSR Stock Exchange Discord Statistics Bot",
      status: runtime.readyAt ? "online" : "starting",
      health: "/health",
      stats: "/stats"
    });
  });

  server.listen(CONFIG.port, () => {
    console.log(`Health server listening on port ${CONFIG.port}`);
  });
}

function publicStatus() {
  return {
    status: runtime.readyAt ? "online" : "starting",
    discord: {
      ready: Boolean(runtime.readyAt),
      bot: client.user ? client.user.tag : null,
      guildId: CONFIG.guildId
    },
    sender: {
      intervalMs: CONFIG.sendIntervalMs,
      sendCount: runtime.sendCount,
      failedSendCount: runtime.failedSendCount,
      lastSendAt: iso(runtime.lastSendAt),
      lastSuccessAt: iso(runtime.lastSuccessAt),
      lastErrorAt: iso(runtime.lastErrorAt),
      lastError: runtime.lastError
    },
    currentWindow: { ...counters },
    lastPayload: runtime.lastPayload,
    uptimeSeconds: Math.floor((Date.now() - runtime.startedAt.getTime()) / 1000)
  };
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload, null, 2));
}

function shutdown() {
  console.log("Shutting down statistics bot...");
  client.destroy();
  process.exit(0);
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

function cleanBaseUrl(value) {
  return value.replace(/\/+$/, "");
}

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.floor(parsed);
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function iso(value) {
  return value instanceof Date ? value.toISOString() : null;
}
