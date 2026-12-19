import { Bot, GrammyError, type Context } from "grammy";
import type { Env } from "../env";
import { htmlEscape, isSuperAdmin, webhookBase, type TgUser } from "../env";
import {
  createDb,
  listSystems,
  registerPlatformUser,
} from "../db/repo";
import { errorText, isTransient, missingWebhookMessage, setWebhook } from "../telegram";
import {
  PLATFORM_ALLOWED_UPDATES,
  changeSystemRate,
  changeSystemVerify,
  createServiceSystem,
  enableBotManagement,
  loadManagedSystem,
  removeServiceSystem,
  resetAllServiceWebhooks,
  setupServiceWebhook,
} from "./ops";
import {
  cancelWizard,
  handleManagedBotCreated,
  handleWizardCallback,
  handleWizardMessage,
  openCreate,
  openHome,
  openSystemList,
} from "./wizard";

export { setupServiceWebhook };

function asUser(ctx: Context): TgUser | null {
  if (!ctx.from) return null;
  return ctx.from;
}

function requirePrivate(ctx: Context): boolean {
  return ctx.chat?.type === "private";
}

export async function initPlatformBot(env: Env): Promise<string> {
  const token = env.PLATFORM_BOT_TOKEN?.trim();
  if (!token) throw new Error("PLATFORM_BOT_TOKEN 未填写");
  const secret = env.WEBHOOK_SECRET_TOKEN?.trim();
  if (!secret) throw new Error("WEBHOOK_SECRET_TOKEN 未填写");
  const base = webhookBase(env);
  if (!base) throw new Error(missingWebhookMessage());
  const bot = new Bot(token);
  if (env.PLATFORM_BOT_DESCRIPTION_ZH) {
    await bot.api.setMyDescription(env.PLATFORM_BOT_DESCRIPTION_ZH, { language_code: "zh" });
  }
  if (env.PLATFORM_BOT_DESCRIPTION_EN) {
    await bot.api.setMyDescription(env.PLATFORM_BOT_DESCRIPTION_EN, { language_code: "en" });
  }
  if (env.PLATFORM_BOT_BIO) {
    await bot.api.setMyShortDescription(env.PLATFORM_BOT_BIO);
  }
  await bot.api.setMyCommands([
    { command: "start", description: "打开主菜单" },
    { command: "menu", description: "打开主菜单" },
    { command: "cancel", description: "取消当前操作" },
    { command: "create", description: "用命令创建客服系统" },
    { command: "list", description: "查看客服系统列表" },
    { command: "delete", description: "删除客服系统" },
    { command: "set_rate", description: "设置消息频率" },
    { command: "set_verify", description: "设置会话验证" },
  ]);
  const managed = await enableBotManagement(bot);
  await setWebhook(token, `${base}/platform`, secret, PLATFORM_ALLOWED_UPDATES);
  return managed
    ? "平台机器人初始化完成，已开启代用户创建机器人。"
    : "平台机器人初始化完成。代创建机器人尚未开启，请在 BotFather 打开 Bot Management Mode 后再初始化一次。";
}

export async function resetServiceWebhooks(env: Env): Promise<{ ok: string[]; failed: string[] }> {
  return resetAllServiceWebhooks(env);
}

async function resetAllWebhooks(ctx: Context, env: Env) {
  const systems = await listSystems(createDb(env.DB));
  if (!systems.length) {
    await ctx.reply("暂无客服系统。", { parse_mode: "HTML" });
    return;
  }
  await ctx.reply(`开始重置 ${systems.length} 个客服机器人的 Webhook…`);
  const { ok, failed } = await resetServiceWebhooks(env);
  const lines = [`完成。成功 ${ok.length} 个，失败 ${failed.length} 个。`];
  if (ok.length) lines.push(`成功：\n${ok.join("\n")}`);
  if (failed.length) lines.push(`失败：\n${failed.join("\n")}`);
  await ctx.reply(lines.join("\n\n"));
}

export function bindPlatformBot(bot: Bot, env: Env) {
  const db = createDb(env.DB);

  bot.command("start", async (ctx) => {
    if (!requirePrivate(ctx)) {
      await ctx.reply("请私聊平台机器人使用该命令。");
      return;
    }
    await openHome(ctx, env);
  });

  bot.command("menu", async (ctx) => {
    if (!requirePrivate(ctx)) {
      await ctx.reply("请私聊平台机器人使用该命令。");
      return;
    }
    await openHome(ctx, env);
  });

  bot.command("cancel", async (ctx) => {
    if (!requirePrivate(ctx)) return;
    await cancelWizard(ctx, env);
  });

  bot.command("initApp", async (ctx) => {
    if (!requirePrivate(ctx)) return;
    const user = asUser(ctx);
    if (!user || !isSuperAdmin(env, user)) {
      await ctx.reply("你没有权限执行此操作。", { parse_mode: "HTML" });
      return;
    }
    try {
      await ctx.reply(await initPlatformBot(env), { parse_mode: "HTML" });
    } catch (error) {
      await ctx.reply(`初始化失败：${htmlEscape(errorText(error))}`, { parse_mode: "HTML" });
    }
  });

  bot.command("resetallwebhook", async (ctx) => {
    if (!requirePrivate(ctx)) {
      await ctx.reply("请私聊平台机器人使用该命令。");
      return;
    }
    const user = asUser(ctx);
    if (!user || !isSuperAdmin(env, user)) {
      await ctx.reply("你没有权限执行此操作。", { parse_mode: "HTML" });
      return;
    }
    await resetAllWebhooks(ctx, env);
  });

  bot.command("create", async (ctx) => {
    if (!requirePrivate(ctx)) {
      await ctx.reply("请私聊平台机器人使用该命令。");
      return;
    }
    const user = asUser(ctx);
    if (!user) return;
    await registerPlatformUser(db, user);
    const args = ctx.match.trim().split(/\s+/).filter(Boolean);
    if (args.length < 2) {
      await openCreate(ctx, env);
      return;
    }
    const botToken = args[0];
    const groupId = Number(args[1]);
    if (!Number.isInteger(groupId)) {
      await ctx.reply("group_id 必须是数字", { parse_mode: "HTML" });
      return;
    }
    const created = await createServiceSystem(env, db, { owner: user, botToken, groupId });
    if (!created.ok) {
      await ctx.reply(htmlEscape(created.error), { parse_mode: "HTML" });
      return;
    }
    await ctx.reply("客服系统创建成功，Webhook 已启用。请向你的客服机器人发送消息进行测试。");
  });

  bot.command("list", async (ctx) => {
    if (!requirePrivate(ctx)) return;
    await openSystemList(ctx, env);
  });

  bot.command("delete", async (ctx) => {
    if (!requirePrivate(ctx)) return;
    const user = asUser(ctx);
    if (!user) return;
    const args = ctx.match.trim().split(/\s+/).filter(Boolean);
    if (!args.length) {
      await ctx.reply("用法：/delete <system_id>");
      return;
    }
    const systemId = Number(args[0]);
    if (!Number.isInteger(systemId)) {
      await ctx.reply("system_id 必须是数字", { parse_mode: "HTML" });
      return;
    }
    const loaded = await loadManagedSystem(env, db, user, systemId);
    if (!loaded.ok) {
      await ctx.reply(loaded.error, { parse_mode: "HTML" });
      return;
    }
    await removeServiceSystem(db, loaded.system);
    await ctx.reply("客服系统已删除，Webhook 已清理。", { parse_mode: "HTML" });
  });

  bot.command("set_rate", async (ctx) => {
    if (!requirePrivate(ctx)) return;
    const user = asUser(ctx);
    if (!user) return;
    const args = ctx.match.trim().split(/\s+/).filter(Boolean);
    if (args.length < 2) {
      await ctx.reply("用法：/set_rate <system_id> <seconds>");
      return;
    }
    const systemId = Number(args[0]);
    const seconds = Number(args[1]);
    if (!Number.isInteger(systemId) || !Number.isInteger(seconds)) {
      await ctx.reply("参数必须是数字", { parse_mode: "HTML" });
      return;
    }
    const loaded = await loadManagedSystem(env, db, user, systemId);
    if (!loaded.ok) {
      await ctx.reply(loaded.error, { parse_mode: "HTML" });
      return;
    }
    await changeSystemRate(db, loaded.system.id, seconds);
    await ctx.reply("已更新消息频率限制。", { parse_mode: "HTML" });
  });

  bot.command("set_verify", async (ctx) => {
    if (!requirePrivate(ctx)) return;
    const user = asUser(ctx);
    if (!user) return;
    const args = ctx.match.trim().split(/\s+/).filter(Boolean);
    if (args.length < 2) {
      await ctx.reply("用法：/set_verify <system_id> <on|off>");
      return;
    }
    const systemId = Number(args[0]);
    if (!Number.isInteger(systemId)) {
      await ctx.reply("参数必须是数字", { parse_mode: "HTML" });
      return;
    }
    const loaded = await loadManagedSystem(env, db, user, systemId);
    if (!loaded.ok) {
      await ctx.reply(loaded.error, { parse_mode: "HTML" });
      return;
    }
    const enabled = ["on", "true", "1"].includes(args[1].toLowerCase());
    await changeSystemVerify(db, loaded.system.id, enabled);
    await ctx.reply("已更新会话验证开关。", { parse_mode: "HTML" });
  });

  bot.on("callback_query:data", async (ctx) => {
    await handleWizardCallback(ctx, env);
  });

  bot.on("managed_bot", async (ctx) => {
    const botUserId = ctx.update.managed_bot?.bot.id;
    if (botUserId) await handleManagedBotCreated(ctx, env, botUserId);
  });

  bot.on("message", async (ctx) => {
    await handleWizardMessage(ctx, env);
  });

  bot.catch(async (err) => {
    console.error("platform handler error", err.error);
    if (isTransient(err.error) || !(err.error instanceof GrammyError)) return;
    try {
      await err.ctx.reply(`操作失败：${htmlEscape(errorText(err.error))}`, { parse_mode: "HTML" });
    } catch (replyError) {
      console.warn("platform error reply failed", replyError);
    }
  });
}
