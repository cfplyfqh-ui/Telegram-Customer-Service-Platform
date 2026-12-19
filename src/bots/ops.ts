import { Bot } from "grammy";
import type { Env, TgUser } from "../env";
import { defaultMessageInterval, isSuperAdmin, webhookBase } from "../env";
import {
  createDb,
  deleteSystem,
  getSystem,
  getSystemByUsername,
  insertSystem,
  listSystems,
  updateSystemPaused,
  updateSystemRate,
  updateSystemVerify,
  updateSystemWebhook,
  type AppDb,
  type ServiceSystemRow,
} from "../db/repo";
import { deleteWebhook, errorText, missingWebhookMessage, missingWebhookSecretMessage, setWebhook } from "../telegram";

export const PLATFORM_ALLOWED_UPDATES = ["message", "edited_message", "callback_query", "managed_bot"];

export function canManageSystem(env: Env, user: TgUser, system: ServiceSystemRow): boolean {
  return system.ownerTgUserId === user.id || isSuperAdmin(env, user);
}

export async function inspectBotToken(
  token: string,
): Promise<{ ok: true; id: number; username: string } | { ok: false; error: string }> {
  try {
    const profile = await new Bot(token).api.getMe();
    if (!profile.username) return { ok: false, error: "Token 无效：机器人没有用户名" };
    return { ok: true, id: profile.id, username: profile.username };
  } catch (error) {
    return { ok: false, error: `Token 无效：${errorText(error)}` };
  }
}

export async function checkGroupReady(token: string, groupId: number): Promise<[true, ""] | [false, string]> {
  const bot = new Bot(token);
  try {
    const chat = await bot.api.getChat(groupId);
    if (chat.type !== "supergroup" && chat.type !== "group") {
      return [false, "请选择群组，不能使用频道或私聊。"];
    }
    if (chat.type !== "supergroup" || !chat.is_forum) {
      return [
        false,
        "该群组未开启话题（Forum）功能。\n请新建私密超级群 → 开启话题 → 布局选「列表」→ 将机器人设为管理员后再重试。",
      ];
    }
    const me = await bot.api.getMe();
    const member = await bot.api.getChatMember(groupId, me.id);
    if (member.status === "creator") return [true, ""];
    if (member.status !== "administrator") {
      return [
        false,
        "客服机器人还不是该群管理员。\n请把它设为管理员，并开启「管理话题」权限，然后点重试。",
      ];
    }
    if (!member.can_manage_topics) {
      return [
        false,
        "客服机器人缺少「管理话题」权限，无法为客户创建会话。\n请打开群组 → 管理员 → 该机器人，开启「管理话题」，然后点重试。",
      ];
    }
    return [true, ""];
  } catch (error) {
    return [false, `无法访问该群组：${errorText(error)}`];
  }
}

export async function setupServiceWebhook(env: Env, token: string, username: string): Promise<string> {
  const base = webhookBase(env);
  const secret = env.WEBHOOK_SECRET_TOKEN?.trim();
  if (!base) throw new Error(missingWebhookMessage());
  if (!secret) throw new Error(missingWebhookSecretMessage());
  const url = `${base}/tgwebhook/${username}`;
  await setWebhook(token, url, secret);
  return url;
}

export async function createServiceSystem(
  env: Env,
  db: AppDb,
  values: { owner: TgUser; botToken: string; groupId: number },
): Promise<{ ok: true; system: ServiceSystemRow } | { ok: false; error: string }> {
  const profile = await inspectBotToken(values.botToken);
  if (!profile.ok) return profile;
  const existing = await getSystemByUsername(db, profile.username);
  if (existing) return { ok: false, error: "该客服系统已存在。" };
  const [ready, reason] = await checkGroupReady(values.botToken, values.groupId);
  if (!ready) return { ok: false, error: reason };
  let webhookUrl: string;
  try {
    webhookUrl = await setupServiceWebhook(env, values.botToken, profile.username);
  } catch (error) {
    return { ok: false, error: `Webhook 设置失败：${errorText(error)}` };
  }
  try {
    if (!env.PLATFORM_BOT_TOKEN) throw new Error("PLATFORM_BOT_TOKEN 未填写");
    const platform = new Bot(env.PLATFORM_BOT_TOKEN);
    const me = await platform.api.getMe();
    const description = env.SERVICE_BOT_DESCRIPTION_TEMPLATE.replaceAll(
      "{platform_username}",
      me.username || "platform",
    );
    await new Bot(values.botToken).api.setMyDescription(description, { language_code: "zh" });
  } catch (error) {
    console.warn("set service bot description failed", error);
  }
  const system = await insertSystem(db, {
    ownerTgUserId: values.owner.id,
    botToken: values.botToken,
    botUsername: profile.username,
    groupId: values.groupId,
    rateLimitSeconds: defaultMessageInterval(env),
    verifyEnabled: true,
    webhookUrl,
  });
  if (!system) return { ok: false, error: "客服系统写入失败" };
  return { ok: true, system };
}

export async function removeServiceSystem(
  db: AppDb,
  system: ServiceSystemRow,
): Promise<void> {
  await deleteWebhook(system.botToken);
  await deleteSystem(db, system.id);
}

export async function changeSystemRate(db: AppDb, systemId: number, seconds: number): Promise<void> {
  await updateSystemRate(db, systemId, seconds);
}

export async function changeSystemVerify(db: AppDb, systemId: number, enabled: boolean): Promise<void> {
  await updateSystemVerify(db, systemId, enabled);
}

export async function changeSystemPaused(db: AppDb, systemId: number, paused: boolean): Promise<void> {
  await updateSystemPaused(db, systemId, paused);
}

export async function resetSystemWebhook(env: Env, db: AppDb, system: ServiceSystemRow): Promise<string> {
  const webhookUrl = await setupServiceWebhook(env, system.botToken, system.botUsername);
  await updateSystemWebhook(db, system.id, webhookUrl);
  return webhookUrl;
}

export async function loadManagedSystem(
  env: Env,
  db: AppDb,
  user: TgUser,
  systemId: number,
): Promise<{ ok: true; system: ServiceSystemRow } | { ok: false; error: string }> {
  const system = await getSystem(db, systemId);
  if (!system) return { ok: false, error: "客服系统不存在" };
  if (!canManageSystem(env, user, system)) return { ok: false, error: "你没有权限管理该客服系统。" };
  return { ok: true, system };
}

export function suggestedManagedUsername(userId: number): string {
  const raw = `kf${userId}bot`;
  if (raw.length <= 32) return raw;
  return `kf${String(userId).slice(-20)}bot`;
}

export async function resetAllServiceWebhooks(env: Env): Promise<{ ok: string[]; failed: string[] }> {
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

export async function enableBotManagement(bot: Bot): Promise<boolean> {
  try {
    await bot.api.setMySettings({ can_manage_bots: true });
  } catch (error) {
    console.warn("enable bot management failed", error);
  }
  try {
    const me = await bot.api.getMe();
    return Boolean(me.can_manage_bots);
  } catch (error) {
    console.warn("read bot management flag failed", error);
    return false;
  }
}
