import { Hono } from "hono";
import { Bot } from "grammy";
import type { BotFullInfo, Update } from "grammy/types";
import { mountAdmin } from "./admin/routes";
import { bindPlatformBot, initPlatformBot } from "./bots/platform";
import { bindServiceBot } from "./bots/service";
import { createDb, getSystemByUsername, listSystems } from "./db/repo";
import type { Env } from "./env";
import { webhookBase } from "./env";
import { resolveEnv } from "./settings";
import { errorText } from "./telegram";

const botInfoCache = new Map<string, BotFullInfo>();

async function openBot(token: string) {
  const bot = new Bot(token);
  const cached = botInfoCache.get(token);
  if (cached) {
    bot.botInfo = cached;
    return bot;
  }
  await bot.init();
  botInfoCache.set(token, bot.botInfo);
  return bot;
}

function authorized(secret: string | undefined, header: string | undefined) {
  return Boolean(secret) && header === secret;
}

export function createApp() {
  const app = new Hono<{ Bindings: Env }>();

  app.get("/status", async (c) => {
    const env = await resolveEnv(c.env);
    const systems = await listSystems(createDb(env.DB));
    return c.json({
      status: "ok",
      platform_bot: env.PLATFORM_BOT_TOKEN ? "configured" : "missing_token",
      webhook_base_url: webhookBase(env) ? "configured" : "missing",
      service_systems_total: systems.length,
      service_systems: systems.map((system) => system.botUsername),
    });
  });

  app.get("/initApp", async (c) => {
    const env = await resolveEnv(c.env);
    if (!authorized(env.WEBHOOK_SECRET_TOKEN, c.req.header("X-Init-Token"))) {
      return c.text("forbidden", 403);
    }
    try {
      return c.text(await initPlatformBot(env));
    } catch (error) {
      return c.text(`初始化失败：${errorText(error)}`, 500);
    }
  });

  app.post("/platform", async (c) => {
    const env = await resolveEnv(c.env);
    if (!authorized(env.WEBHOOK_SECRET_TOKEN, c.req.header("X-Telegram-Bot-Api-Secret-Token"))) {
      return c.text("forbidden", 403);
    }
    if (!env.PLATFORM_BOT_TOKEN) return c.text("PLATFORM_BOT_TOKEN 未填写", 500);
    const update = await c.req.json<Update>();
    const bot = await openBot(env.PLATFORM_BOT_TOKEN);
    bindPlatformBot(bot, env);
    await bot.handleUpdate(update);
    return c.text("ok");
  });

  app.post("/tgwebhook/:username", async (c) => {
    const env = await resolveEnv(c.env);
    if (!authorized(env.WEBHOOK_SECRET_TOKEN, c.req.header("X-Telegram-Bot-Api-Secret-Token"))) {
      return c.text("forbidden", 403);
    }
    const username = c.req.param("username");
    const system = await getSystemByUsername(createDb(env.DB), username);
    if (!system) return c.text("not found", 404);
    const update = await c.req.json<Update>();
    const bot = await openBot(system.botToken);
    bindServiceBot(bot, env, system);
    await bot.handleUpdate(update);
    return c.text("ok");
  });

  mountAdmin(app);

  app.notFound((c) => c.text("not found", 404));
  return app;
}
