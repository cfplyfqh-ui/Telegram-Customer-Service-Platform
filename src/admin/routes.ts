import type { Context, Hono } from "hono";
import { Bot } from "grammy";
import type { Env } from "../env";
import { initPlatformBot, resetServiceWebhooks, setupServiceWebhook, updatePlatformCommands } from "../bots/platform";
import { createDb, deleteSystem, updateSystemRate, updateSystemVerify, updateSystemWebhook } from "../db/repo";
import { listNotices, notifyConfig, reportProblem, saveNotifyConfig } from "../notify";
import { deleteWebhook, errorText, missingWebhookMessage, missingWebhookSecretMessage } from "../telegram";
import { DEFAULT_TIME_ZONE, formatInTimeZone, isValidTimeZone, webhookBase } from "../env";
import {
  configuredTimeZone,
  readSettings,
  resolveEnv,
  saveSettings,
  secretConfigured,
  textSettingKeys,
} from "../settings";
import {
  clearSession,
  establishSession,
  hasSession,
  passwordIsConfigured,
  setAdminPassword,
  verifyPassword,
} from "./auth";
import {
  getCustomerDetail,
  getSystemSummary,
  getSystemToken,
  listCustomers,
  listPlatformUsers,
  listSystemSummaries,
  listThreadMessages,
  listThreads,
  loadDashboard,
  pageSize,
  type SystemSummary,
} from "./data";
import { bars, esc, layout, loginPage, pager, type NavKey } from "./view";

function pageQuery(value: string | undefined): number {
  const page = Number(value ?? "0");
  return Number.isInteger(page) && page > 0 ? page : 0;
}

function noticeOf(c: Context): string | undefined {
  const value = c.req.query("notice");
  return value ? value.slice(0, 500) : undefined;
}

function render(c: Context, title: string, active: NavKey, body: string, error?: string): Response {
  return c.html(
    layout({
      title,
      active,
      body,
      notice: noticeOf(c),
      error,
    }),
  );
}

function redirectNotice(path: string, notice: string): Response {
  const joiner = path.includes("?") ? "&" : "?";
  return new Response(null, {
    status: 302,
    headers: { Location: `${path}${joiner}notice=${encodeURIComponent(notice)}` },
  });
}

export function mountAdmin(admin: Hono<{ Bindings: Env }>): void {
  const requireAdmin = async (c: Context<{ Bindings: Env }>, next: () => Promise<void>) => {
    const path = new URL(c.req.url).pathname;
    if (path === "/admin/login") return next();
    if (!(await hasSession(c))) return c.redirect("/admin/login");
    return next();
  };
  admin.use("/admin", requireAdmin);
  admin.use("/admin/*", requireAdmin);

  admin.get("/admin/login", async (c) => {
    if (await hasSession(c)) return c.redirect("/admin");
    const ready = await passwordIsConfigured(c.env);
    return c.html(loginPage(ready ? undefined : "尚未配置后台密码。请先在 Workers Secrets 设置 ADMIN_PASSWORD。"));
  });

  admin.post("/admin/login", async (c) => {
    const body = await c.req.parseBody();
    const password = String(body.password ?? "");
    if (!(await passwordIsConfigured(c.env))) {
      return c.html(loginPage("尚未配置后台密码。请先在 Workers Secrets 设置 ADMIN_PASSWORD。"), 503);
    }
    if (!(await verifyPassword(c.env, password))) return c.html(loginPage("密码不正确"), 401);
    await establishSession(c);
    return c.redirect("/admin");
  });

  admin.post("/admin/logout", (c) => {
    clearSession(c);
    return c.redirect("/admin/login");
  });

  admin.get("/admin", async (c) => {
    const zone = await configuredTimeZone(c.env);
    const data = await loadDashboard(c.env);
    const cards = [
      ["客服系统", data.systems],
      ["客户", data.customers],
      ["平台用户", data.platformUsers],
      ["消息总数", data.messages],
      ["今日消息", data.messagesToday],
      ["近 7 日消息", data.messages7d],
      ["已验证客户", data.verified],
      ["客户发出", data.customerMessages],
      ["客服发出", data.staffMessages],
    ]
      .map(([label, value]) => `<div class="card"><b>${esc(value)}</b><span>${esc(label)}</span></div>`)
      .join("");
    const rows = data.bySystem
      .map(
        (row) =>
          `<tr><td><a href="/admin/systems/${row.id}">@${esc(row.username)}</a></td><td>${esc(row.customers)}</td><td>${esc(row.messages)}</td></tr>`,
      )
      .join("");
    return render(
      c,
      "概览",
      "home",
      `<p class="meta">统计时间：${esc(timeZoneLabel(zone))}，现在 ${esc(formatInTimeZone(new Date().toISOString(), zone))}</p>
       <div class="cards">${cards}</div>
       <h2>近 7 日消息</h2>${bars(data.days)}
       <h2>各客服机器人</h2>
       <table><thead><tr><th>机器人</th><th>客户</th><th>消息</th></tr></thead><tbody>${rows || `<tr><td colspan="3">还没有客服系统</td></tr>`}</tbody></table>`,
    );
  });

  admin.get("/admin/settings", async (c) => render(c, "平台设置", "settings", await settingsForm(c.env)));

  admin.post("/admin/settings", async (c) => {
    const form = await c.req.parseBody();
    const action = String(form.action ?? "save");
    try {
      if (action === "commands") {
        const env = await resolveEnv(c.env);
        return redirectNotice("/admin/settings", await updatePlatformCommands(env));
      }
      await persistSettings(c.env, form);
      const env = await resolveEnv(c.env);
      if (action === "init") {
        const message = await initPlatformBot(env);
        return redirectNotice("/admin/settings", message);
      }
      if (action === "reset") {
        if (!webhookBase(env)) throw new Error(missingWebhookMessage());
        if (!env.WEBHOOK_SECRET_TOKEN?.trim()) throw new Error(missingWebhookSecretMessage());
        const result = await resetServiceWebhooks(env);
        return redirectNotice(
          "/admin/settings",
          `Webhook 已重置。成功 ${result.ok.length} 个，失败 ${result.failed.length} 个。${result.failed.slice(0, 5).join("；")}`,
        );
      }
      return redirectNotice("/admin/settings", "设置已保存");
    } catch (error) {
      return render(c, "平台设置", "settings", await settingsForm(c.env), errorText(error));
    }
  });

  admin.get("/admin/notices", async (c) => render(c, "系统通知", "notices", await noticesPage(c.env)));

  admin.post("/admin/notices", async (c) => {
    const form = await c.req.parseBody();
    const action = String(form.action ?? "save");
    try {
      await saveNotifyConfig(c.env, String(form.gateway_url ?? ""), String(form.gateway_token ?? ""));
      const env = await resolveEnv(c.env);
      if (action === "test") {
        const message = await reportProblem(env, {
          title: "系统通知测试",
          body: "后台手动发送的测试通知。如果收到这条消息，说明通知网关已经接通。",
          key: `test-${Date.now()}`,
          force: true,
        });
        return redirectNotice("/admin/notices", message);
      }
      return redirectNotice("/admin/notices", "通知设置已保存");
    } catch (error) {
      return render(c, "系统通知", "notices", await noticesPage(c.env), errorText(error));
    }
  });

  admin.get("/admin/systems", async (c) => {
    const systems = await listSystemSummaries(c.env);
    const rows = systems
      .map(
        (system) => `<tr>
          <td><a href="/admin/systems/${system.id}">@${esc(system.bot_username)}</a></td>
          <td>${esc(system.group_id)}</td>
          <td>${esc(system.customers)}</td>
          <td>${esc(system.messages)}</td>
          <td>${esc(system.rate_limit_seconds)} 秒</td>
          <td>${system.verify_enabled ? "开" : "关"}</td>
        </tr>`,
      )
      .join("");
    return render(
      c,
      "客服机器人",
      "systems",
      `<table><thead><tr><th>机器人</th><th>群组</th><th>客户</th><th>消息</th><th>限速</th><th>验证</th></tr></thead><tbody>${rows || `<tr><td colspan="6">还没有客服系统。可在平台机器人里按步骤创建。</td></tr>`}</tbody></table>`,
    );
  });

  admin.get("/admin/systems/:id", async (c) => {
    const system = await getSystemSummary(c.env, Number(c.req.param("id")));
    if (!system) return c.text("客服系统不存在", 404);
    return render(c, `@${system.bot_username}`, "systems", systemForm(system));
  });

  admin.post("/admin/systems/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const system = await getSystemSummary(c.env, id);
    if (!system) return c.text("客服系统不存在", 404);
    const form = await c.req.parseBody();
    const action = String(form.action ?? "save");
    try {
      if (action === "delete") {
        if (String(form.confirm_username ?? "") !== system.bot_username) {
          return render(c, `@${system.bot_username}`, "systems", systemForm(system), "请输入机器人用户名以确认删除");
        }
        const token = await getSystemToken(c.env, id);
        if (token) await deleteWebhook(token.bot_token);
        await deleteSystem(createDb(c.env.DB), id);
        return redirectNotice("/admin/systems", `@${system.bot_username} 已删除`);
      }
      const seconds = Number(form.rate_limit_seconds);
      if (!Number.isInteger(seconds) || seconds < 0) throw new Error("发言间隔必须是大于等于 0 的整数");
      await updateSystemRate(createDb(c.env.DB), id, seconds);
      await updateSystemVerify(createDb(c.env.DB), id, form.verify_enabled === "on");
      const replacement = String(form.bot_token ?? "").trim();
      const env = await resolveEnv(c.env);
      if (replacement) {
        const profile = await new Bot(replacement).api.getMe();
        if (!profile.username) throw new Error("Token 无效：机器人没有用户名");
        await c.env.DB.prepare("UPDATE service_system SET bot_token = ?1, bot_username = ?2 WHERE id = ?3")
          .bind(replacement, profile.username, id)
          .run();
        const url = await setupServiceWebhook(env, replacement, profile.username);
        await updateSystemWebhook(createDb(env.DB), id, url);
        return redirectNotice(`/admin/systems/${id}`, "客服机器人已更新，并重新设置了 Webhook");
      }
      if (action === "webhook") {
        const token = await getSystemToken(c.env, id);
        if (!token) throw new Error("找不到机器人 Token");
        const url = await setupServiceWebhook(env, token.bot_token, token.bot_username);
        await updateSystemWebhook(createDb(env.DB), id, url);
        return redirectNotice(`/admin/systems/${id}`, "Webhook 已重新设置");
      }
      return redirectNotice(`/admin/systems/${id}`, "已保存");
    } catch (error) {
      const fresh = (await getSystemSummary(c.env, id)) ?? system;
      return render(c, `@${fresh.bot_username}`, "systems", systemForm(fresh), errorText(error));
    }
  });

  admin.get("/admin/users", async (c) => {
    const q = c.req.query("q")?.trim() ?? "";
    const systemId = Number(c.req.query("system") ?? "0") || 0;
    const page = pageQuery(c.req.query("page"));
    const tab = c.req.query("tab") === "platform" ? "platform" : "customer";
    const systems = await listSystemSummaries(c.env);
    const clock = await timeFormatter(c.env);
    if (tab === "platform") {
      const data = await listPlatformUsers(c.env, page);
      const rows = data.rows
        .map(
          (user) =>
            `<tr><td>${esc(user.tg_user_id)}</td><td>${esc(user.tg_username ? `@${user.tg_username}` : "")}</td><td>${esc(clock(user.created_at))}</td></tr>`,
        )
        .join("");
      return render(
        c,
        "用户",
        "users",
        `${userTabs("platform")}
         <table><thead><tr><th>Telegram ID</th><th>用户名</th><th>登记时间</th></tr></thead><tbody>${rows || `<tr><td colspan="3">暂无平台用户</td></tr>`}</tbody></table>
         ${pager("/admin/users?tab=platform", page, data.total, pageSize())}`,
      );
    }
    const data = await listCustomers(c.env, { q, systemId, page });
    const options = systems
      .map(
        (system) =>
          `<option value="${system.id}" ${system.id === systemId ? "selected" : ""}>@${esc(system.bot_username)}</option>`,
      )
      .join("");
    const rows = data.rows
      .map((user) => {
        const name = user.nickname || [user.first_name, user.last_name].filter(Boolean).join(" ");
        return `<tr>
          <td><a href="/admin/users/${user.id}">${esc(name || user.tg_user_id)}</a></td>
          <td>${esc(user.tg_user_id)}</td>
          <td>${esc(user.tg_username ? `@${user.tg_username}` : "")}</td>
          <td>@${esc(user.bot_username ?? "")}</td>
          <td>${user.verified ? "已验证" : "未验证"}</td>
          <td>${esc(clock(user.last_chat_at))}</td>
        </tr>`;
      })
      .join("");
    const base = `/admin/users?q=${encodeURIComponent(q)}&system=${systemId}`;
    return render(
      c,
      "用户",
      "users",
      `${userTabs("customer")}
       <form class="row" method="get" action="/admin/users">
         <input type="text" name="q" value="${esc(q)}" placeholder="ID、用户名或昵称">
         <select name="system"><option value="0">全部客服系统</option>${options}</select>
         <button type="submit">筛选</button>
       </form>
       <table><thead><tr><th>名称</th><th>Telegram ID</th><th>用户名</th><th>客服机器人</th><th>验证</th><th>最后聊天</th></tr></thead><tbody>${rows || `<tr><td colspan="6">没有匹配的客户</td></tr>`}</tbody></table>
       ${pager(base, page, data.total, pageSize())}`,
    );
  });

  admin.get("/admin/users/:id", async (c) => {
    const clock = await timeFormatter(c.env);
    const user = await getCustomerDetail(c.env, Number(c.req.param("id")));
    if (!user) return c.text("用户不存在", 404);
    const name = user.nickname || [user.first_name, user.last_name].filter(Boolean).join(" ") || String(user.tg_user_id);
    const chatLink = user.message_thread_id
      ? `<a href="/admin/chats/${user.system_id}/${user.message_thread_id}">查看会话</a>`
      : "还没有话题";
    const username = user.tg_username
      ? `<a href="https://t.me/${esc(user.tg_username)}">@${esc(user.tg_username)}</a>`
      : "无";
    return render(
      c,
      name,
      "users",
      `<div class="cards">
        <div class="card"><b>${esc(user.tg_user_id)}</b><span>Telegram ID</span></div>
        <div class="card"><b>${user.verified ? "已验证" : "未验证"}</b><span>人机验证</span></div>
        <div class="card"><b>${user.is_premium ? "是" : "否"}</b><span>Premium</span></div>
        <div class="card"><b>${esc(user.last_broadcast)}</b><span>上次群发</span></div>
      </div>
      <h2>资料</h2>
      <table><tbody>
        <tr><th>名称</th><td>${esc(name)}</td></tr>
        <tr><th>用户名</th><td>${username}</td></tr>
        <tr><th>客服机器人</th><td><a href="/admin/systems/${user.system_id}">@${esc(user.bot_username ?? "")}</a></td></tr>
        <tr><th>话题</th><td>${esc(user.message_thread_id || "无")} · ${chatLink}</td></tr>
        <tr><th>最后聊天</th><td>${esc(clock(user.last_chat_at))}</td></tr>
        <tr><th>登记时间</th><td>${esc(clock(user.created_at))}</td></tr>
      </tbody></table>`,
    );
  });

  admin.get("/admin/chats", async (c) => {
    const clock = await timeFormatter(c.env);
    const systemId = Number(c.req.query("system") ?? "0") || 0;
    const page = pageQuery(c.req.query("page"));
    const systems = await listSystemSummaries(c.env);
    const data = await listThreads(c.env, { systemId, page });
    const options = systems
      .map(
        (system) =>
          `<option value="${system.id}" ${system.id === systemId ? "selected" : ""}>@${esc(system.bot_username)}</option>`,
      )
      .join("");
    const rows = data.rows
      .map((thread) => {
        const who = thread.nickname || (thread.tg_username ? `@${thread.tg_username}` : thread.tg_user_id || "未知客户");
        return `<tr>
          <td><a href="/admin/chats/${thread.system_id}/${thread.message_thread_id}">${esc(who)}</a></td>
          <td>@${esc(thread.bot_username ?? "")}</td>
          <td>${esc(thread.messages)}</td>
          <td>${esc(clock(thread.last_at))}</td>
        </tr>`;
      })
      .join("");
    return render(
      c,
      "历史会话",
      "chats",
      `<form class="row" method="get" action="/admin/chats">
         <select name="system"><option value="0">全部客服系统</option>${options}</select>
         <button type="submit">筛选</button>
       </form>
       <table><thead><tr><th>客户</th><th>机器人</th><th>消息数</th><th>最后时间</th></tr></thead><tbody>${rows || `<tr><td colspan="4">还没有会话记录</td></tr>`}</tbody></table>
       ${pager(`/admin/chats?system=${systemId}`, page, data.total, pageSize())}`,
    );
  });

  admin.get("/admin/chats/:systemId/:threadId", async (c) => {
    const systemId = Number(c.req.param("systemId"));
    const threadId = Number(c.req.param("threadId"));
    const clock = await timeFormatter(c.env);
    const lines = await listThreadMessages(c.env, systemId, threadId);
    const system = await getSystemSummary(c.env, systemId);
    const bubbles = lines
      .map((line) => {
        const staff = line.direction === "a2u";
        const who = staff ? line.from_username || line.from_user_id || "客服" : "客户";
        const text = line.message_text?.trim() || "（非文本或媒体消息）";
        return `<article class="bubble ${staff ? "staff" : ""}"><div class="meta">${esc(who)} · ${esc(clock(line.created_at))}</div><div>${esc(text)}</div></article>`;
      })
      .join("");
    return render(
      c,
      system ? `@${system.bot_username} 的会话` : "会话",
      "chats",
      `<p class="meta">话题 ${esc(threadId)} · <a href="/admin/chats?system=${systemId}">返回列表</a></p><div class="chat">${bubbles || "<p>这条话题还没有文字记录。</p>"}</div>`,
    );
  });
}

const TIME_ZONES: { id: string; label: string }[] = [
  { id: "Asia/Shanghai", label: "北京时间（东八区）" },
  { id: "Asia/Hong_Kong", label: "香港" },
  { id: "Asia/Taipei", label: "台北" },
  { id: "Asia/Tokyo", label: "东京" },
  { id: "Asia/Singapore", label: "新加坡" },
  { id: "Asia/Seoul", label: "首尔" },
  { id: "UTC", label: "协调世界时" },
  { id: "Europe/London", label: "伦敦" },
  { id: "Europe/Paris", label: "巴黎" },
  { id: "America/New_York", label: "纽约" },
  { id: "America/Los_Angeles", label: "洛杉矶" },
  { id: "Australia/Sydney", label: "悉尼" },
];

function timeZoneLabel(zone: string): string {
  return TIME_ZONES.find((item) => item.id === zone)?.label ?? zone;
}

function timeZoneOptions(selected: string): string {
  const zones = TIME_ZONES.some((item) => item.id === selected)
    ? TIME_ZONES
    : [{ id: selected, label: selected }, ...TIME_ZONES];
  return zones
    .map((item) => `<option value="${esc(item.id)}" ${item.id === selected ? "selected" : ""}>${esc(item.label)}</option>`)
    .join("");
}

async function timeFormatter(env: Env): Promise<(value: string | null | undefined) => string> {
  const zone = await configuredTimeZone(env);
  return (value) => formatInTimeZone(value, zone);
}

function userTabs(active: "customer" | "platform"): string {
  return `<p class="row"><a class="button ${active === "customer" ? "" : "secondary"}" href="/admin/users">客户</a><a class="button ${active === "platform" ? "" : "secondary"}" href="/admin/users?tab=platform">平台用户</a></p>`;
}

async function settingsForm(env: Env): Promise<string> {
  const saved = await readSettings(env);
  const effective = await resolveEnv(env);
  const text = (key: string) => esc(saved[key] ?? (effective as unknown as Record<string, string | undefined>)[key] ?? "");
  const flag = (key: "DELETE_TOPIC_AS_FOREVER_BAN" | "DELETE_USER_MESSAGE_ON_CLEAR_CMD") =>
    (saved[key] ?? effective[key]) === "TRUE" ? "checked" : "";
  return `<form class="stack" method="post" action="/admin/settings">
    <h2>平台机器人</h2>
    <p class="meta">Token 来源：${esc(secretConfigured(saved, env, "PLATFORM_BOT_TOKEN"))}。Webhook 密钥来源：${esc(secretConfigured(saved, env, "WEBHOOK_SECRET_TOKEN"))}。留空表示不修改。</p>
    <label>平台机器人 Token<input type="password" name="PLATFORM_BOT_TOKEN" autocomplete="off" placeholder="留空则保持不变"></label>
    <label>Webhook 密钥<input type="password" name="WEBHOOK_SECRET_TOKEN" autocomplete="off" placeholder="留空则保持不变"></label>
    <label>Webhook 根地址<input type="text" name="WEBHOOK_BASE_URL" value="${text("WEBHOOK_BASE_URL")}" placeholder="https://你的域名"></label>
    <h2>时区</h2>
    <p class="meta">后台里的时间、今日消息和近 7 日统计都按这个时区计算。默认是北京时间。</p>
    <label>时区<select name="TIMEZONE">${timeZoneOptions(saved.TIMEZONE || effective.TIMEZONE || DEFAULT_TIME_ZONE)}</select></label>
    <h2>文案</h2>
    <label>欢迎语<textarea name="WELCOME_MESSAGE">${text("WELCOME_MESSAGE")}</textarea></label>
    <label>平台简介（中文）<textarea name="PLATFORM_BOT_DESCRIPTION_ZH">${text("PLATFORM_BOT_DESCRIPTION_ZH")}</textarea></label>
    <label>平台简介（英文）<textarea name="PLATFORM_BOT_DESCRIPTION_EN">${text("PLATFORM_BOT_DESCRIPTION_EN")}</textarea></label>
    <label>平台短介绍<input type="text" name="PLATFORM_BOT_BIO" value="${text("PLATFORM_BOT_BIO")}"></label>
    <label>客服机器人简介模板<input type="text" name="SERVICE_BOT_DESCRIPTION_TEMPLATE" value="${text("SERVICE_BOT_DESCRIPTION_TEMPLATE")}"></label>
    <h2>权限与验证</h2>
    <label>超管数字 ID，逗号分隔<input type="text" name="SUPER_ADMIN_IDS" value="${text("SUPER_ADMIN_IDS")}"></label>
    <label>超管用户名，逗号分隔<input type="text" name="SUPER_ADMIN_USERNAMES" value="${text("SUPER_ADMIN_USERNAMES")}"></label>
    <label>默认发言间隔（秒）<input type="number" min="0" name="MESSAGE_INTERVAL" value="${text("MESSAGE_INTERVAL")}"></label>
    <label>限速提示（中文）<input type="text" name="RATE_LIMIT_MESSAGE_ZH" value="${text("RATE_LIMIT_MESSAGE_ZH")}"></label>
    <label>限速提示（英文）<input type="text" name="RATE_LIMIT_MESSAGE_EN" value="${text("RATE_LIMIT_MESSAGE_EN")}"></label>
    <label>数学题提示（中文）<input type="text" name="MATH_QUESTION_ZH" value="${text("MATH_QUESTION_ZH")}"></label>
    <label>数学题提示（英文）<input type="text" name="MATH_QUESTION_EN" value="${text("MATH_QUESTION_EN")}"></label>
    <label>答对（中文）<input type="text" name="MATH_RIGHT_ZH" value="${text("MATH_RIGHT_ZH")}"></label>
    <label>答对（英文）<input type="text" name="MATH_RIGHT_EN" value="${text("MATH_RIGHT_EN")}"></label>
    <label>答错（中文）<input type="text" name="MATH_WRONG_ZH" value="${text("MATH_WRONG_ZH")}"></label>
    <label>答错（英文）<input type="text" name="MATH_WRONG_EN" value="${text("MATH_WRONG_EN")}"></label>
    <label><span><input type="checkbox" name="DELETE_TOPIC_AS_FOREVER_BAN" value="TRUE" ${flag("DELETE_TOPIC_AS_FOREVER_BAN")}> 删除话题后永久不再自动重建</span></label>
    <label><span><input type="checkbox" name="DELETE_USER_MESSAGE_ON_CLEAR_CMD" value="TRUE" ${flag("DELETE_USER_MESSAGE_ON_CLEAR_CMD")}> /clear 时同时删除用户侧消息</span></label>
    <h2>后台密码</h2>
    <label>新密码，至少 8 位。留空则不修改<input type="password" name="admin_password" autocomplete="new-password"></label>
    <div class="row">
      <button type="submit" name="action" value="save">保存</button>
      <button class="secondary" type="submit" name="action" value="init">保存并初始化平台机器人</button>
      <button class="secondary" type="submit" name="action" value="reset">保存并重置全部客服 Webhook</button>
    </div>
  </form>
  <form class="stack" method="post" action="/admin/settings">
    <h2>命令菜单</h2>
    <p class="meta">把平台机器人的命令菜单更新为 /start、/menu、/cancel。旧的创建和管理命令会从菜单中移除。</p>
    <div class="row">
      <button class="secondary" type="submit" name="action" value="commands">一键更新命令</button>
    </div>
  </form>`;
}

async function persistSettings(env: Env, form: Record<string, unknown>): Promise<void> {
  const entries: Record<string, string> = {};
  for (const key of textSettingKeys()) {
    if (key === "DELETE_TOPIC_AS_FOREVER_BAN" || key === "DELETE_USER_MESSAGE_ON_CLEAR_CMD") {
      entries[key] = form[key] === "TRUE" ? "TRUE" : "FALSE";
      continue;
    }
    entries[key] = String(form[key] ?? "");
  }
  const zone = entries.TIMEZONE.trim() || DEFAULT_TIME_ZONE;
  if (!isValidTimeZone(zone)) throw new Error("时区无效，请从列表中选择");
  entries.TIMEZONE = zone;
  const base = entries.WEBHOOK_BASE_URL.trim();
  if (base && !base.startsWith("https://")) throw new Error("Webhook 根地址必须以 https:// 开头");
  entries.WEBHOOK_BASE_URL = base.replace(/\/+$/, "");
  const interval = Number(entries.MESSAGE_INTERVAL);
  if (!Number.isInteger(interval) || interval < 0) throw new Error("默认发言间隔必须是大于等于 0 的整数");
  const token = String(form.PLATFORM_BOT_TOKEN ?? "").trim();
  const secret = String(form.WEBHOOK_SECRET_TOKEN ?? "").trim();
  if (token) {
    if (!token.includes(":")) throw new Error("平台机器人 Token 格式不正确");
    entries.PLATFORM_BOT_TOKEN = token;
  }
  if (secret) entries.WEBHOOK_SECRET_TOKEN = secret;
  const password = String(form.admin_password ?? "");
  if (password) {
    if (password.length < 8) throw new Error("后台密码至少 8 位");
    await setAdminPassword(env, password);
  }
  await saveSettings(env, entries);
}

function systemForm(system: SystemSummary): string {
  return `<p class="meta">群组 ${esc(system.group_id)} · 所有者 ${esc(system.owner_tg_user_id)} · 客户 ${esc(system.customers)} · 消息 ${esc(system.messages)}</p>
  <p class="meta">当前 Webhook：${esc(system.webhook_url || "未设置")}</p>
  <form class="stack" method="post" action="/admin/systems/${system.id}">
    <label>发言间隔（秒）<input type="number" min="0" name="rate_limit_seconds" value="${esc(system.rate_limit_seconds)}"></label>
    <label><span><input type="checkbox" name="verify_enabled" value="on" ${system.verify_enabled ? "checked" : ""}> 开启数学题验证</span></label>
    <label>更换机器人 Token，留空则不修改<input type="password" name="bot_token" autocomplete="off"></label>
    <div class="row">
      <button type="submit" name="action" value="save">保存</button>
      <button class="secondary" type="submit" name="action" value="webhook">重新设置 Webhook</button>
    </div>
  </form>
  <h2>删除</h2>
  <form class="stack" method="post" action="/admin/systems/${system.id}">
    <label>输入 @${esc(system.bot_username)} 的用户名（不含 @）以确认<input type="text" name="confirm_username"></label>
    <button class="danger" type="submit" name="action" value="delete">删除客服系统</button>
  </form>
  <p><a href="/admin/chats?system=${system.id}">查看该机器人的历史会话</a> · <a href="/admin/users?system=${system.id}">查看客户</a></p>`;
}

const NOTICE_STATUS: Record<string, string> = {
  success: "已送达",
  partial: "部分渠道失败",
  failed: "发送失败",
  skipped: "未发送",
};

async function noticesPage(env: Env): Promise<string> {
  const clock = await timeFormatter(env);
  const config = await notifyConfig(env);
  const rows = await listNotices(env);
  const body = rows
    .map(
      (row) => `<tr>
        <td>${esc(clock(row.created_at))}</td>
        <td>${esc(NOTICE_STATUS[row.status] ?? row.status)}</td>
        <td>${esc(row.title)}</td>
        <td>${esc(row.body)}</td>
        <td>${esc(row.detail ?? "")}</td>
      </tr>`,
    )
    .join("");
  return `<p class="meta">数据库写不进去、转发失败、后台任务失败时，会向通知网关发一条消息。同类问题 5 分钟内只发一次。令牌来源：${config.token ? "已配置" : "未配置"}。</p>
  <form class="stack" method="post" action="/admin/notices">
    <label>通知地址<input type="text" name="gateway_url" value="${esc(config.url)}" placeholder="https://notify.dayaya.cc/api/v1/notify"></label>
    <label>分组令牌<input type="password" name="gateway_token" autocomplete="off" placeholder="留空则保持不变"></label>
    <div class="row">
      <button type="submit" name="action" value="save">保存</button>
      <button class="secondary" type="submit" name="action" value="test">保存并发送测试</button>
    </div>
  </form>
  <h2>最近通知</h2>
  <table><thead><tr><th>时间</th><th>结果</th><th>标题</th><th>内容</th><th>网关返回</th></tr></thead>
  <tbody>${body || `<tr><td colspan="5">还没有通知</td></tr>`}</tbody></table>`;
}
