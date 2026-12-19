import { Bot, type Context } from "grammy";
import type { InlineKeyboardButton, ReplyKeyboardMarkup } from "grammy/types";
import type { Env, TgUser } from "../env";
import { defaultMessageInterval, htmlEscape, isSuperAdmin } from "../env";
import {
  clearWizard,
  createDb,
  getWizard,
  listSystemsFor,
  registerPlatformUser,
  saveWizard,
  type AppDb,
  type PlatformWizardRow,
  type ServiceSystemRow,
} from "../db/repo";
import { errorText } from "../telegram";
import {
  changeSystemRate,
  changeSystemVerify,
  checkGroupReady,
  createServiceSystem,
  enableBotManagement,
  inspectBotToken,
  loadManagedSystem,
  removeServiceSystem,
  resetAllServiceWebhooks,
  resetSystemWebhook,
  suggestedManagedUsername,
} from "./ops";

const WIZARD_TTL_MS = 30 * 60 * 1000;
const PAGE_SIZE = 6;
const TOKEN_RE = /(\d{6,}:[A-Za-z0-9_-]{20,})/;

type WizardFlow = "create" | "manage" | "admin";

interface WizardPayload {
  token?: string;
  botUserId?: number;
  botUsername?: string;
  groupId?: number;
  groupTitle?: string;
  systemId?: number;
  page?: number;
  source?: "paste" | "managed";
}

interface WizardState {
  flow: WizardFlow;
  step: string;
  payload: WizardPayload;
}

function asUser(ctx: Context): TgUser | null {
  if (!ctx.from) return null;
  return ctx.from;
}

function expiresAt(): string {
  return new Date(Date.now() + WIZARD_TTL_MS).toISOString();
}

function parsePayload(raw: string): WizardPayload {
  try {
    const value = JSON.parse(raw) as WizardPayload;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function inline(rows: InlineKeyboardButton[][]) {
  return { inline_keyboard: rows };
}

function btn(text: string, data: string): InlineKeyboardButton {
  return { text, callback_data: data };
}

function urlBtn(text: string, url: string): InlineKeyboardButton {
  return { text, url };
}

async function persist(db: AppDb, userId: number, state: WizardState) {
  await saveWizard(db, {
    tgUserId: userId,
    flow: state.flow,
    step: state.step,
    payload: JSON.stringify(state.payload),
    expiresAt: expiresAt(),
  });
}

async function loadState(db: AppDb, userId: number): Promise<WizardState | null> {
  const row = await getWizard(db, userId);
  if (!row) return null;
  if (row.expiresAt <= new Date().toISOString()) {
    await clearWizard(db, userId);
    return null;
  }
  return rowToState(row);
}

function rowToState(row: PlatformWizardRow): WizardState {
  return {
    flow: row.flow as WizardFlow,
    step: row.step,
    payload: parsePayload(row.payload),
  };
}

async function show(
  ctx: Context,
  text: string,
  markup?: { inline_keyboard: InlineKeyboardButton[][] } | ReplyKeyboardMarkup | { remove_keyboard: true },
  edit = false,
) {
  if (edit && ctx.callbackQuery?.message && markup && "inline_keyboard" in markup) {
    try {
      await ctx.editMessageText(text, {
        parse_mode: "HTML",
        reply_markup: markup,
        link_preview_options: { is_disabled: true },
      });
      return;
    } catch (error) {
      console.warn("edit wizard message failed", error);
    }
  }
  const chatId = ctx.chat?.id ?? ctx.from?.id;
  if (!chatId) return;
  await ctx.api.sendMessage(chatId, text, {
    parse_mode: "HTML",
    reply_markup: markup,
    link_preview_options: { is_disabled: true },
  });
}

function navRow(back?: string): InlineKeyboardButton[] {
  const row: InlineKeyboardButton[] = [];
  if (back) row.push(btn("返回", back));
  row.push(btn("取消", "x:cancel"));
  return row;
}

function homeKeyboard(env: Env, user: TgUser) {
  const rows: InlineKeyboardButton[][] = [
    [btn("创建客服系统", "m:create")],
    [btn("我的客服系统", "m:list")],
    [btn("使用说明", "m:help")],
  ];
  if (isSuperAdmin(env, user)) rows.push([btn("平台管理", "m:admin")]);
  return inline(rows);
}

function helpText() {
  return [
    "<b>使用说明</b>",
    "1. 新建一个私密超级群，开启话题，布局选择「列表」。",
    "2. 准备一个客服机器人：可以粘贴现有 Token，也可以让平台机器人帮你创建。",
    "3. 把客服机器人加入群组，设为管理员，并开启「管理话题」权限。",
    "4. 回到这里，按按钮完成创建。",
    "",
    "创建完成后，客户私聊客服机器人，消息会进入群组里对应的话题。",
  ].join("\n");
}

async function sendHome(ctx: Context, env: Env, user: TgUser, db: AppDb, edit = false) {
  await clearWizard(db, user.id);
  const hello = isSuperAdmin(env, user)
    ? `你好管理员 ${htmlEscape(user.first_name)}(${user.id})`
    : `${htmlEscape(user.first_name)} 同学`;
  await show(
    ctx,
    `${hello}\n\n${htmlEscape(env.WELCOME_MESSAGE)}\n\n请选择要做的事情：`,
    homeKeyboard(env, user),
    edit,
  );
}

function systemLabel(system: ServiceSystemRow) {
  return `@${system.botUsername} · 验证${system.verifyEnabled ? "开" : "关"} · ${system.rateLimitSeconds}秒`;
}

async function groupTitleOf(system: ServiceSystemRow): Promise<string> {
  try {
    const chat = await new Bot(system.botToken).api.getChat(system.groupId);
    if ("title" in chat && chat.title) return chat.title;
  } catch (error) {
    console.warn("read group title failed", system.botUsername, error);
  }
  return String(system.groupId);
}

function detailText(system: ServiceSystemRow, groupTitle: string) {
  return [
    `<b>@${htmlEscape(system.botUsername)}</b>`,
    `ID：${system.id}`,
    `群组：${htmlEscape(groupTitle)}`,
    `发言间隔：${system.rateLimitSeconds} 秒`,
    `会话验证：${system.verifyEnabled ? "开" : "关"}`,
  ].join("\n");
}

function detailKeyboard(systemId: number) {
  return inline([
    [btn("修改发言间隔", `s:${systemId}:rate`), btn("开关会话验证", `s:${systemId}:v`)],
    [btn("重置 Webhook", `s:${systemId}:w`), btn("删除", `s:${systemId}:d`)],
    [btn("返回列表", "m:list"), btn("主菜单", "m:home")],
  ]);
}

async function renderList(
  ctx: Context,
  env: Env,
  user: TgUser,
  db: AppDb,
  page: number,
  edit = false,
) {
  const systems = await listSystemsFor(db, user.id, isSuperAdmin(env, user));
  if (!systems.length) {
    await persist(db, user.id, { flow: "manage", step: "list", payload: { page: 0 } });
    await show(ctx, "还没有客服系统。", inline([[btn("去创建", "m:create")], [btn("主菜单", "m:home")]]), edit);
    return;
  }
  const totalPages = Math.max(1, Math.ceil(systems.length / PAGE_SIZE));
  const current = Math.min(Math.max(page, 0), totalPages - 1);
  const slice = systems.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE);
  const rows = slice.map((system) => [btn(systemLabel(system), `s:${system.id}`)]);
  const pager: InlineKeyboardButton[] = [];
  if (current > 0) pager.push(btn("上一页", `m:list:${current - 1}`));
  if (current < totalPages - 1) pager.push(btn("下一页", `m:list:${current + 1}`));
  if (pager.length) rows.push(pager);
  rows.push([btn("创建客服系统", "m:create"), btn("主菜单", "m:home")]);
  await persist(db, user.id, { flow: "manage", step: "list", payload: { page: current } });
  await show(ctx, `请选择要管理的客服系统（${current + 1}/${totalPages}）：`, inline(rows), edit);
}

async function renderDetail(ctx: Context, env: Env, user: TgUser, db: AppDb, systemId: number, edit = false) {
  const loaded = await loadManagedSystem(env, db, user, systemId);
  if (!loaded.ok) {
    await show(ctx, loaded.error, inline([[btn("返回列表", "m:list")]]), edit);
    return;
  }
  await persist(db, user.id, { flow: "manage", step: "detail", payload: { systemId } });
  await show(ctx, detailText(loaded.system, await groupTitleOf(loaded.system)), detailKeyboard(systemId), edit);
}

async function startCreate(ctx: Context, user: TgUser, db: AppDb, edit = false) {
  await persist(db, user.id, { flow: "create", step: "prep", payload: {} });
  await show(
    ctx,
    [
      "<b>创建客服系统 · 准备</b>",
      "开始前请确认：",
      "1. 已新建私密超级群，并开启话题，布局选「列表」",
      "2. 稍后会把客服机器人拉进该群，设为管理员，并开启「管理话题」",
      "",
      "客服机器人可以现在就准备好，也可以下一步再创建。",
    ].join("\n"),
    inline([[btn("我已完成，下一步", "c:source")], navRow("m:home")]),
    edit,
  );
}

async function askSource(ctx: Context, user: TgUser, db: AppDb, payload: WizardPayload, edit = false) {
  await persist(db, user.id, { flow: "create", step: "source", payload });
  await show(
    ctx,
    [
      "<b>创建客服系统 · 选择机器人</b>",
      "请选择一种方式：",
      "1. 我已有客服机器人：粘贴 BotFather 发给你的 Token",
      "2. 还没有机器人：通过 Telegram 官方页面直接创建，平台会自动取得 Token",
    ].join("\n"),
    inline([
      [btn("粘贴现有 Token", "c:paste")],
      [btn("还没有，帮我创建", "c:make")],
      navRow("c:prep"),
    ]),
    edit,
  );
}

async function askToken(ctx: Context, user: TgUser, db: AppDb, payload: WizardPayload, edit = false) {
  await persist(db, user.id, { flow: "create", step: "token", payload: { ...payload, source: "paste" } });
  await show(
    ctx,
    [
      "<b>创建客服系统 · 粘贴 Token</b>",
      "请直接发送 BotFather 提供的 Token。",
      "格式类似：<code>123456:ABC-DEF...</code>",
      "收到后我会尽快删除这条消息。",
    ].join("\n"),
    inline([navRow("c:source")]),
    edit,
  );
}

async function askManaged(ctx: Context, env: Env, user: TgUser, db: AppDb, payload: WizardPayload) {
  if (!env.PLATFORM_BOT_TOKEN) {
    await ctx.reply("平台机器人尚未配置 Token。");
    return;
  }
  const platform = new Bot(env.PLATFORM_BOT_TOKEN);
  const ready = await enableBotManagement(platform);
  const me = await platform.api.getMe();
  if (!ready || !me.username) {
    await persist(db, user.id, { flow: "create", step: "source", payload });
    await show(
      ctx,
      [
        "当前还不能代你创建机器人。",
        "请管理员在 @BotFather 打开该平台机器人的 Bot Management Mode，或重新执行初始化。",
        "你也可以改用粘贴现有 Token。",
      ].join("\n"),
      inline([[btn("粘贴现有 Token", "c:paste")], navRow("c:source")]),
    );
    return;
  }
  const username = suggestedManagedUsername(user.id);
  const name = "在线客服";
  const link = `https://t.me/newbot/${me.username}/${username}?name=${encodeURIComponent(name)}`;
  await persist(db, user.id, { flow: "create", step: "managed", payload: { ...payload, source: "managed" } });
  await ctx.reply(
    [
      "<b>创建客服系统 · 申请机器人</b>",
      "请点击下方按钮，在 Telegram 页面确认名称和用户名。",
      "创建完成后我会自动取得 Token，你不用再去 BotFather 复制。",
    ].join("\n"),
    {
      parse_mode: "HTML",
      reply_markup: {
        keyboard: [
          [
            {
              text: "创建客服机器人",
              request_managed_bot: {
                request_id: 2,
                suggested_name: name,
                suggested_username: username,
              },
            },
          ],
        ],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    },
  );
  await show(
    ctx,
    `如果按钮没有出现，也可以打开这个链接：\n${htmlEscape(link)}`,
    inline([
      [urlBtn("打开创建页面", link)],
      [btn("改用粘贴 Token", "c:paste")],
      navRow("c:source"),
    ]),
  );
}

async function askInvite(ctx: Context, user: TgUser, db: AppDb, payload: WizardPayload, edit = false) {
  await persist(db, user.id, { flow: "create", step: "invite", payload });
  await show(
    ctx,
    [
      "<b>创建客服系统 · 加入群组</b>",
      `已识别客服机器人 @${htmlEscape(payload.botUsername || "")}`,
      "请把它加入已开启话题的超级群，设为管理员，并开启「管理话题」权限。",
      "完成后点下一步，再选择这个群组。权限不足时将无法完成创建。",
    ].join("\n"),
    inline([[btn("已加入，下一步", "c:group")], navRow("c:source")]),
    edit,
  );
}

async function askGroup(ctx: Context, user: TgUser, db: AppDb, payload: WizardPayload) {
  await persist(db, user.id, { flow: "create", step: "group", payload });
  await ctx.reply(
    [
      "<b>创建客服系统 · 选择群组</b>",
      "请点击下方按钮，选择已开启话题、且你是管理员的超级群。",
      "如果客户端没有出现选群按钮，可以改用手动输入群组 ID。",
    ].join("\n"),
    {
      parse_mode: "HTML",
      reply_markup: {
        keyboard: [
          [
            {
              text: "选择客服群组",
              request_chat: {
                request_id: 1,
                chat_is_channel: false,
                chat_is_forum: true,
                request_title: true,
                user_administrator_rights: {
                  is_anonymous: false,
                  can_manage_chat: true,
                  can_delete_messages: true,
                  can_manage_video_chats: false,
                  can_restrict_members: false,
                  can_promote_members: true,
                  can_change_info: true,
                  can_invite_users: true,
                  can_post_stories: false,
                  can_edit_stories: false,
                  can_delete_stories: false,
                  can_manage_topics: true,
                  can_send_welcome_messages: false,
                },
              },
            },
          ],
        ],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    },
  );
  await show(
    ctx,
    "选好群组后我会检查话题是否开启，以及机器人是否为管理员并拥有「管理话题」权限。",
    inline([[btn("手动输入群组 ID", "c:gid")], navRow("c:invite")]),
  );
}

async function askGroupId(ctx: Context, user: TgUser, db: AppDb, payload: WizardPayload, edit = false) {
  await persist(db, user.id, { flow: "create", step: "group_id", payload });
  await ctx.reply("请发送群组 ID，例如 <code>-1001234567890</code>", {
    parse_mode: "HTML",
    reply_markup: { remove_keyboard: true },
  });
  await show(ctx, "发送后我会立即检查该群组。", inline([navRow("c:group")]), edit);
}

async function askConfirm(ctx: Context, env: Env, user: TgUser, db: AppDb, payload: WizardPayload, edit = false) {
  await persist(db, user.id, { flow: "create", step: "confirm", payload });
  await ctx.reply("群组检查通过。", { reply_markup: { remove_keyboard: true } }).catch(() => undefined);
  await show(
    ctx,
    [
      "<b>创建客服系统 · 确认</b>",
      `机器人：@${htmlEscape(payload.botUsername || "")}`,
      `群组：${payload.groupTitle ? `${htmlEscape(payload.groupTitle)} ` : ""}${payload.groupId}`,
      `默认发言间隔：${defaultMessageInterval(env)} 秒`,
      "默认会话验证：开",
      "",
      "确认后会启用该客服机器人。创建完成后仍可再改间隔和验证。",
    ].join("\n"),
    inline([[btn("确认创建", "c:ok")], navRow("c:group")]),
    edit,
  );
}

async function acceptToken(
  ctx: Context,
  db: AppDb,
  user: TgUser,
  token: string,
  source: "paste" | "managed",
) {
  const profile = await inspectBotToken(token);
  if (!profile.ok) {
    await tell(ctx, user.id, htmlEscape(profile.error));
    return false;
  }
  const payload: WizardPayload = {
    token,
    botUserId: profile.id,
    botUsername: profile.username,
    source,
  };
  await askInvite(ctx, user, db, payload);
  return true;
}

async function verifyAndConfirm(
  ctx: Context,
  env: Env,
  user: TgUser,
  db: AppDb,
  payload: WizardPayload,
  groupId: number,
  groupTitle?: string,
) {
  if (!payload.token) {
    await askSource(ctx, user, db, payload);
    return;
  }
  const [ready, reason] = await checkGroupReady(payload.token, groupId);
  if (!ready) {
    await persist(db, user.id, {
      flow: "create",
      step: "group",
      payload: { ...payload, groupId, groupTitle },
    });
    await show(
      ctx,
      `${htmlEscape(reason)}\n\n设置好后点「重试」。权限通过前不会创建客服系统。`,
      inline([
        [btn("重试", "c:recheck")],
        [btn("重新选择群组", "c:group")],
        navRow("c:invite"),
      ]),
    );
    return;
  }
  await askConfirm(ctx, env, user, db, { ...payload, groupId, groupTitle });
}

async function tell(ctx: Context, userId: number, text: string) {
  const chatId = ctx.chat?.id ?? userId;
  await ctx.api.sendMessage(chatId, text, {
    parse_mode: "HTML",
    reply_markup: { remove_keyboard: true },
  });
}

export async function handleManagedBotCreated(ctx: Context, env: Env, botUserId: number) {
  const user = asUser(ctx);
  if (!user || !env.PLATFORM_BOT_TOKEN) return;
  if (ctx.chat && ctx.chat.type !== "private") return;
  const db = createDb(env.DB);
  await registerPlatformUser(db, user);
  let token: string;
  try {
    token = await ctx.api.getManagedBotToken(botUserId);
  } catch (error) {
    await tell(ctx, user.id, `已收到新机器人，但读取 Token 失败：${htmlEscape(errorText(error))}`);
    return;
  }
  const state = await loadState(db, user.id);
  if (state?.flow === "create" && state.payload.token && state.payload.botUserId === botUserId) {
    return;
  }
  if (state && state.flow !== "create") {
    await tell(ctx, user.id, "已收到你新建的机器人。请先完成或取消当前操作，再从主菜单创建客服系统。");
    return;
  }
  await tell(ctx, user.id, "已创建客服机器人，正在读取授权…");
  await acceptToken(ctx, db, user, token, "managed");
}

async function handleCreateText(ctx: Context, env: Env, user: TgUser, db: AppDb, state: WizardState, text: string) {
  if (state.step === "token") {
    const matched = text.match(TOKEN_RE);
    if (ctx.message) await ctx.deleteMessage().catch(() => undefined);
    if (!matched) {
      await ctx.reply("没有识别到 Token，请重新粘贴完整 Token。");
      return;
    }
    await acceptToken(ctx, db, user, matched[1], "paste");
    return;
  }
  if (state.step === "group_id" || state.step === "group") {
    const groupId = Number(text.trim());
    if (!Number.isInteger(groupId)) {
      await ctx.reply("群组 ID 必须是数字，例如 -1001234567890。");
      return;
    }
    await verifyAndConfirm(ctx, env, user, db, state.payload, groupId);
    return;
  }
  if (state.step === "managed") {
    await ctx.reply("请点击「创建客服机器人」，或打开创建链接完成申请。");
    return;
  }
  await ctx.reply("请使用下方按钮继续，或发送 /cancel 取消。");
}

async function handleManageText(ctx: Context, env: Env, user: TgUser, db: AppDb, state: WizardState, text: string) {
  if (state.step !== "rate_custom" || !state.payload.systemId) {
    await ctx.reply("请使用按钮继续，或发送 /cancel 取消。");
    return;
  }
  const seconds = Number(text.trim());
  if (!Number.isInteger(seconds) || seconds < 0) {
    await ctx.reply("请输入大于等于 0 的整数秒数。");
    return;
  }
  const loaded = await loadManagedSystem(env, db, user, state.payload.systemId);
  if (!loaded.ok) {
    await ctx.reply(loaded.error);
    return;
  }
  await changeSystemRate(db, loaded.system.id, seconds);
  await renderDetail(ctx, env, user, db, loaded.system.id);
}

export async function handleWizardMessage(ctx: Context, env: Env): Promise<boolean> {
  if (ctx.chat?.type !== "private" || !ctx.message) return false;
  const user = asUser(ctx);
  if (!user) return false;
  const db = createDb(env.DB);
  if (ctx.message.managed_bot_created?.bot.id) {
    await handleManagedBotCreated(ctx, env, ctx.message.managed_bot_created.bot.id);
    return true;
  }
  const state = await loadState(db, user.id);
  if (ctx.message.chat_shared) {
    if (!state || state.flow !== "create") {
      await ctx.reply("请先从主菜单开始创建客服系统。", { reply_markup: { remove_keyboard: true } });
      return true;
    }
    await verifyAndConfirm(
      ctx,
      env,
      user,
      db,
      state.payload,
      ctx.message.chat_shared.chat_id,
      ctx.message.chat_shared.title,
    );
    return true;
  }
  if (!state) return false;
  const text = ctx.message.text?.trim();
  if (!text || text.startsWith("/")) return false;
  await registerPlatformUser(db, user);
  if (state.flow === "create") await handleCreateText(ctx, env, user, db, state, text);
  else await handleManageText(ctx, env, user, db, state, text);
  return true;
}

export async function handleWizardCallback(ctx: Context, env: Env) {
  const user = asUser(ctx);
  const data = ctx.callbackQuery?.data;
  if (!user || !data) return;
  if (ctx.chat?.type !== "private") {
    await ctx.answerCallbackQuery({ text: "请私聊平台机器人使用。" });
    return;
  }
  await ctx.answerCallbackQuery();
  const db = createDb(env.DB);
  await registerPlatformUser(db, user);
  const state = await loadState(db, user.id);

  if (data === "m:home" || data === "x:cancel") {
    await sendHome(ctx, env, user, db, true);
    return;
  }
  if (data === "m:help") {
    await show(ctx, helpText(), inline([[btn("主菜单", "m:home")]]), true);
    return;
  }
  if (data === "m:create" || data === "c:prep") {
    await startCreate(ctx, user, db, true);
    return;
  }
  if (data === "c:source") {
    await askSource(ctx, user, db, state?.payload ?? {}, true);
    return;
  }
  if (data === "c:paste") {
    await askToken(ctx, user, db, state?.payload ?? {}, true);
    return;
  }
  if (data === "c:make") {
    await askManaged(ctx, env, user, db, state?.payload ?? {});
    return;
  }
  if (data === "c:invite") {
    if (!state?.payload.token) {
      await askSource(ctx, user, db, {}, true);
      return;
    }
    await askInvite(ctx, user, db, state.payload, true);
    return;
  }
  if (data === "c:group") {
    if (!state?.payload.token) {
      await askSource(ctx, user, db, {}, true);
      return;
    }
    await askGroup(ctx, user, db, state.payload);
    return;
  }
  if (data === "c:gid") {
    if (!state?.payload.token) {
      await askSource(ctx, user, db, {}, true);
      return;
    }
    await askGroupId(ctx, user, db, state.payload, true);
    return;
  }
  if (data === "c:recheck") {
    if (!state?.payload.token || !state.payload.groupId) {
      await askGroup(ctx, user, db, state?.payload ?? {});
      return;
    }
    await verifyAndConfirm(ctx, env, user, db, state.payload, state.payload.groupId, state.payload.groupTitle);
    return;
  }
  if (data === "c:ok") {
    if (!state?.payload.token || !state.payload.groupId) {
      await startCreate(ctx, user, db, true);
      return;
    }
    const created = await createServiceSystem(env, db, {
      owner: user,
      botToken: state.payload.token,
      groupId: state.payload.groupId,
    });
    if (!created.ok) {
      await persist(db, user.id, {
        flow: "create",
        step: "group",
        payload: state.payload,
      });
      await show(
        ctx,
        `${htmlEscape(created.error)}\n\n设置好后点「重试」。权限通过前不会创建客服系统。`,
        inline([[btn("重试", "c:recheck")], [btn("重新选择群组", "c:group")], navRow("m:home")]),
        true,
      );
      return;
    }
    await clearWizard(db, user.id);
    await show(
      ctx,
      [
        "大功告成！你的客服机器人已创建成功。",
        `请向 @${htmlEscape(created.system.botUsername)} 发送消息进行测试。`,
      ].join("\n"),
      inline([
        [btn("管理这个机器人", `s:${created.system.id}`)],
        [btn("主菜单", "m:home")],
      ]),
      true,
    );
    return;
  }
  if (data === "m:list" || data.startsWith("m:list:")) {
    const page = data === "m:list" ? 0 : Number(data.slice("m:list:".length));
    await renderList(ctx, env, user, db, Number.isInteger(page) ? page : 0, true);
    return;
  }
  if (data === "m:admin") {
    if (!isSuperAdmin(env, user)) {
      await ctx.reply("你没有权限执行此操作。");
      return;
    }
    await persist(db, user.id, { flow: "admin", step: "menu", payload: {} });
    await show(
      ctx,
      "<b>平台管理</b>\n初始化会重新设置平台机器人命令和 Webhook。重置会更新全部客服机器人的 Webhook。",
      inline([
        [btn("重置全部 Webhook", "a:reset")],
        [btn("主菜单", "m:home")],
      ]),
      true,
    );
    return;
  }
  if (data === "a:reset") {
    if (!isSuperAdmin(env, user)) return;
    await persist(db, user.id, { flow: "admin", step: "reset", payload: {} });
    await show(ctx, "确认重置全部客服机器人的 Webhook？", inline([[btn("确认重置", "a:resetok")], [btn("返回", "m:admin")]]), true);
    return;
  }
  if (data === "a:resetok") {
    if (!isSuperAdmin(env, user)) return;
    await ctx.reply("开始重置全部客服机器人的 Webhook…");
    const result = await resetAllServiceWebhooks(env);
    await clearWizard(db, user.id);
    const lines = [`完成。成功 ${result.ok.length} 个，失败 ${result.failed.length} 个。`];
    if (result.ok.length) lines.push(`成功：\n${result.ok.join("\n")}`);
    if (result.failed.length) lines.push(`失败：\n${result.failed.join("\n")}`);
    await show(ctx, htmlEscape(lines.join("\n\n")), inline([[btn("主菜单", "m:home")]]));
    return;
  }

  const detail = data.match(/^s:(\d+)$/);
  if (detail) {
    await renderDetail(ctx, env, user, db, Number(detail[1]), true);
    return;
  }
  const action = data.match(/^s:(\d+):(rate|rc|v|w|wok|d|dok|r:\d+)$/);
  if (!action) return;
  const systemId = Number(action[1]);
  const loaded = await loadManagedSystem(env, db, user, systemId);
  if (!loaded.ok) {
    await show(ctx, loaded.error, inline([[btn("返回列表", "m:list")]]), true);
    return;
  }
  const system = loaded.system;
  const kind = action[2];
  if (kind === "rate") {
    await persist(db, user.id, { flow: "manage", step: "rate", payload: { systemId } });
    await show(
      ctx,
      `当前发言间隔：${system.rateLimitSeconds} 秒\n请选择新的间隔：`,
      inline([
        [btn("0 秒", `s:${systemId}:r:0`), btn("3 秒", `s:${systemId}:r:3`), btn("5 秒", `s:${systemId}:r:5`)],
        [btn("10 秒", `s:${systemId}:r:10`), btn("30 秒", `s:${systemId}:r:30`), btn("自定义", `s:${systemId}:rc`)],
        [btn("返回", `s:${systemId}`)],
      ]),
      true,
    );
    return;
  }
  if (kind.startsWith("r:")) {
    await changeSystemRate(db, system.id, Number(kind.slice(2)));
    await renderDetail(ctx, env, user, db, system.id, true);
    return;
  }
  if (kind === "rc") {
    await persist(db, user.id, { flow: "manage", step: "rate_custom", payload: { systemId } });
    await show(ctx, "请发送新的发言间隔秒数，0 表示不限制。", inline([[btn("返回", `s:${systemId}`)]]), true);
    return;
  }
  if (kind === "v") {
    await changeSystemVerify(db, system.id, !system.verifyEnabled);
    await renderDetail(ctx, env, user, db, system.id, true);
    return;
  }
  if (kind === "w") {
    await persist(db, user.id, { flow: "manage", step: "webhook", payload: { systemId } });
    await show(
      ctx,
      `确认重新设置 @${htmlEscape(system.botUsername)} 的 Webhook？`,
      inline([[btn("确认重置", `s:${systemId}:wok`)], [btn("返回", `s:${systemId}`)]]),
      true,
    );
    return;
  }
  if (kind === "wok") {
    try {
      await resetSystemWebhook(env, db, system);
      await renderDetail(ctx, env, user, db, system.id, true);
    } catch (error) {
      await show(ctx, `Webhook 设置失败：${htmlEscape(errorText(error))}`, detailKeyboard(system.id), true);
    }
    return;
  }
  if (kind === "d") {
    await persist(db, user.id, { flow: "manage", step: "delete", payload: { systemId } });
    await show(
      ctx,
      `删除后，@${htmlEscape(system.botUsername)} 将停止接待客户。请再次确认。`,
      inline([[btn(`确认删除 @${system.botUsername}`, `s:${systemId}:dok`)], [btn("返回", `s:${systemId}`)]]),
      true,
    );
    return;
  }
  if (kind === "dok") {
    await removeServiceSystem(db, system);
    await renderList(ctx, env, user, db, 0, true);
  }
}

export async function openHome(ctx: Context, env: Env) {
  const user = asUser(ctx);
  if (!user) return;
  const db = createDb(env.DB);
  await registerPlatformUser(db, user);
  await sendHome(ctx, env, user, db);
}

export async function cancelWizard(ctx: Context, env: Env) {
  const user = asUser(ctx);
  if (!user) return;
  const db = createDb(env.DB);
  await sendHome(ctx, env, user, db);
}

