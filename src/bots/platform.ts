import { Bot, GrammyError, type Context } from "grammy";
import type { Env } from "../env";
import {
  defaultMessageInterval,
  fullName,
  htmlEscape,
  isSuperAdmin,
  webhookBase,
  type TgUser,
} from "../env";
import {
  createDb,
  deleteSystem,
  getSystem,
  getSystemByUsername,
  insertSystem,
  listSystems,
  listSystemsFor,
  registerPlatformUser,
  updateSystemRate,
  updateSystemVerify,
  updateSystemWebhook,
} from "../db/repo";
import { deleteWebhook, errorText, isTransient, missingWebhookMessage, setWebhook } from "../telegram";

const INTRO = [
  "使用方法：",
  "1. 新建一个私密群并开启话题功能",
  "2. 布局选择 列表",
  "3. 创建一个客服机器人",
  "4. 将客服机器人加入群组并设置管理员",
  "5. 使用/create命令创建客服系统",
  "",
  "可用命令：",
  "/create <bot_token> <group_id>  创建客服系统",
  "/list  查看客服系统列表",
  "/delete <system_id>  删除客服系统",
  "/set_rate <system_id> <seconds>  设置消息频率",
  "/set_verify <system_id> <on|off>  设置会话验证",
  "/initApp  初始化平台机器人",
].join("\n");

function asUser(ctx: Context): TgUser | null {
  if (!ctx.from) return null;
  return ctx.from;
}

function requirePrivate(ctx: Context): boolean {
  if (ctx.chat?.type === "private") return true;
  return false;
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
    { command: "create", description: "创建客服系统" },
    { command: "list", description: "查看客服系统列表" },
    { command: "delete", description: "删除客服系统" },
    { command: "set_rate", description: "设置消息频率" },
    { command: "set_verify", description: "设置会话验证" },
  ]);
  await setWebhook(token, `${base}/platform`, secret);
  return "平台机器人初始化完成";
}

async function checkGroupReady(token: string, groupId: number): Promise<[true, ""] | [false, string]> {
  const bot = new Bot(token);
  try {
    const chat = await bot.api.getChat(groupId);
    if (chat.type !== "supergroup" && chat.type !== "group") {
      return [false, "group_id 必须是群组 ID，不能是频道或私聊。"];
    }
    if (chat.type !== "supergroup" || !chat.is_forum) {
      return [
        false,
        "该群组未开启话题（Forum）功能。\n请新建私密超级群 → 开启话题 → 布局选「列表」→ 将机器人设为管理员后再重试。",
      ];
    }
    const me = await bot.api.getMe();
    const member = await bot.api.getChatMember(groupId, me.id);
    if (member.status !== "administrator" && member.status !== "member") {
      return [false, "请先将该客服机器人加入群组并赋予管理员权限后再重试。"];
    }
    return [true, ""];
  } catch (error) {
    return [false, `无法访问该群组：${errorText(error)}`];
  }
}

export async function setupServiceWebhook(env: Env, token: string, username: string): Promise<string> {
  const base = webhookBase(env);
  const secret = env.WEBHOOK_SECRET_TOKEN?.trim();
  if (!base || !secret) throw new Error(missingWebhookMessage());
  const url = `${base}/tgwebhook/${username}`;
  await setWebhook(token, url, secret);
  return url;
}

export function bindPlatformBot(bot: Bot, env: Env) {
  const db = createDb(env.DB);

  bot.command("start", async (ctx) => {
    if (!requirePrivate(ctx)) {
      await ctx.reply("请私聊平台机器人使用该命令。");
      return;
    }
    const user = asUser(ctx);
    if (!user) return;
    await registerPlatformUser(db, user);
    const intro = `${env.WELCOME_MESSAGE}\n\n${INTRO}`;
    if (isSuperAdmin(env, user)) {
      await ctx.reply(`你好管理员 ${user.first_name}(${user.id})\n\n${intro}`);
    } else {
      await ctx.reply(`${fullName(user)} 同学：\n\n${intro}`);
    }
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
      await ctx.reply(
        "格式错误，请使用：/create <bot_token> <group_id>\n示例：/create 123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11 -1001234567890",
      );
      return;
    }
    const botToken = args[0];
    const groupId = Number(args[1]);
    if (!Number.isInteger(groupId)) {
      await ctx.reply("group_id 必须是数字", { parse_mode: "HTML" });
      return;
    }
    const service = new Bot(botToken);
    let profile;
    try {
      profile = await service.api.getMe();
    } catch (error) {
      await ctx.reply(`Token 无效：${htmlEscape(errorText(error))}`, { parse_mode: "HTML" });
      return;
    }
    if (!profile.username) {
      await ctx.reply("Token 无效：机器人没有用户名", { parse_mode: "HTML" });
      return;
    }
    const [ready, reason] = await checkGroupReady(botToken, groupId);
    if (!ready) {
      await ctx.reply(reason, { parse_mode: "HTML" });
      return;
    }
    const existing = await getSystemByUsername(db, profile.username);
    if (existing) {
      await ctx.reply("该客服系统已存在。", { parse_mode: "HTML" });
      return;
    }
    let webhookUrl: string;
    try {
      webhookUrl = await setupServiceWebhook(env, botToken, profile.username);
    } catch (error) {
      await ctx.reply(`Webhook 设置失败：${htmlEscape(errorText(error))}`, { parse_mode: "HTML" });
      return;
    }
    try {
      if (!env.PLATFORM_BOT_TOKEN) throw new Error("PLATFORM_BOT_TOKEN 未填写");
      const platform = new Bot(env.PLATFORM_BOT_TOKEN);
      const me = await platform.api.getMe();
      const description = env.SERVICE_BOT_DESCRIPTION_TEMPLATE.replaceAll(
        "{platform_username}",
        me.username || "platform",
      );
      await service.api.setMyDescription(description, { language_code: "zh" });
    } catch (error) {
      console.warn("set service bot description failed", error);
    }
    await insertSystem(db, {
      ownerTgUserId: user.id,
      botToken,
      botUsername: profile.username,
      groupId,
      rateLimitSeconds: defaultMessageInterval(env),
      verifyEnabled: true,
      webhookUrl,
    });
    await ctx.reply("客服系统创建成功，Webhook 已启用。请向你的客服机器人发送消息进行测试。");
  });

  bot.command("list", async (ctx) => {
    if (!requirePrivate(ctx)) return;
    const user = asUser(ctx);
    if (!user) return;
    await registerPlatformUser(db, user);
    const systems = await listSystemsFor(db, user.id, isSuperAdmin(env, user));
    if (!systems.length) {
      await ctx.reply("暂无客服系统。", { parse_mode: "HTML" });
      return;
    }
    await ctx.reply(
      systems
        .map(
          (system) =>
            `ID:${system.id} | @${system.botUsername} | 群组:${system.groupId} | 速率:${system.rateLimitSeconds}s | 验证:${system.verifyEnabled ? "开" : "关"}`,
        )
        .join("\n"),
    );
  });

  bot.command("delete", async (ctx) => {
    if (!requirePrivate(ctx)) return;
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
    const system = await getSystem(db, systemId);
    if (!system) {
      await ctx.reply("客服系统不存在", { parse_mode: "HTML" });
      return;
    }
    await deleteWebhook(system.botToken);
    await deleteSystem(db, system.id);
    await ctx.reply("客服系统已删除，Webhook 已清理。", { parse_mode: "HTML" });
  });

  bot.command("set_rate", async (ctx) => {
    if (!requirePrivate(ctx)) return;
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
    const system = await getSystem(db, systemId);
    if (!system) {
      await ctx.reply("客服系统不存在", { parse_mode: "HTML" });
      return;
    }
    await updateSystemRate(db, system.id, seconds);
    await ctx.reply("已更新消息频率限制。", { parse_mode: "HTML" });
  });

  bot.command("set_verify", async (ctx) => {
    if (!requirePrivate(ctx)) return;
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
    const system = await getSystem(db, systemId);
    if (!system) {
      await ctx.reply("客服系统不存在", { parse_mode: "HTML" });
      return;
    }
    const enabled = ["on", "true", "1"].includes(args[1].toLowerCase());
    await updateSystemVerify(db, system.id, enabled);
    await ctx.reply("已更新会话验证开关。", { parse_mode: "HTML" });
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

export async function resetServiceWebhooks(env: Env): Promise<{ ok: string[]; failed: string[] }> {
  const db = createDb(env.DB);
  const systems = await listSystems(db);
  const ok: string[] = [];
  const failed: string[] = [];
  for (const system of systems) {
    try {
      const webhookUrl = await setupServiceWebhook(env, system.botToken, system.botUsername);
      await updateSystemWebhook(db, system.id, webhookUrl);
      ok.push(`@${system.botUsername}`);
    } catch (error) {
      failed.push(`@${system.botUsername}: ${errorText(error)}`);
    }
  }
  return { ok, failed };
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
