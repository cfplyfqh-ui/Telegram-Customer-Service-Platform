import type { Env } from "./env";
import { utcNowIso, webhookBase } from "./env";
import { readSettings, saveSettings } from "./settings";
import { errorText } from "./telegram";

export const NOTIFY_GATEWAY_URL = "NOTIFY_GATEWAY_URL";
export const NOTIFY_GATEWAY_TOKEN = "NOTIFY_GATEWAY_TOKEN";
const DEFAULT_GATEWAY = "https://notify.dayaya.cc/api/v1/notify";
const COOLDOWN_KEY = "notify_cooldown";
const COOLDOWN_MS = 5 * 60 * 1000;

const memoryCooldown = new Map<string, number>();

export interface NoticeRow {
  id: number;
  title: string;
  body: string;
  status: string;
  detail: string | null;
  created_at: string;
}

export async function notifyConfig(env: Env): Promise<{ url: string; token: string }> {
  const settings = await readSettings(env);
  const url = (settings[NOTIFY_GATEWAY_URL] || env.NOTIFY_GATEWAY_URL || DEFAULT_GATEWAY).trim() || DEFAULT_GATEWAY;
  const token = (settings[NOTIFY_GATEWAY_TOKEN] || env.NOTIFY_GATEWAY_TOKEN || "").trim();
  return { url, token };
}

export async function saveNotifyConfig(env: Env, url: string, token: string): Promise<void> {
  const entries: Record<string, string> = {};
  const nextUrl = url.trim().replace(/\/+$/, "");
  if (nextUrl && !nextUrl.startsWith("https://")) throw new Error("通知地址必须以 https:// 开头");
  if (nextUrl) entries[NOTIFY_GATEWAY_URL] = nextUrl;
  if (token.trim()) entries[NOTIFY_GATEWAY_TOKEN] = token.trim();
  if (Object.keys(entries).length) await saveSettings(env, entries);
}

export async function listNotices(env: Env): Promise<NoticeRow[]> {
  try {
    const result = await env.DB.prepare(
      "SELECT id, title, body, status, detail, created_at FROM system_notice ORDER BY id DESC LIMIT 40",
    ).all<NoticeRow>();
    return result.results ?? [];
  } catch (error) {
    console.error("list notices failed", error);
    return [];
  }
}

async function cooledDown(env: Env, key: string): Promise<boolean> {
  const now = Date.now();
  const seen = memoryCooldown.get(key);
  if (seen && now - seen < COOLDOWN_MS) return true;
  try {
    const settings = await readSettings(env);
    const raw = settings[COOLDOWN_KEY];
    const parsed = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    const last = parsed[key];
    if (typeof last === "number" && now - last < COOLDOWN_MS) {
      memoryCooldown.set(key, last);
      return true;
    }
  } catch (error) {
    console.warn("notify cooldown read failed", error);
  }
  return false;
}

async function markSent(env: Env, key: string): Promise<void> {
  const now = Date.now();
  memoryCooldown.set(key, now);
  try {
    const settings = await readSettings(env);
    const parsed = settings[COOLDOWN_KEY] ? (JSON.parse(settings[COOLDOWN_KEY]) as Record<string, number>) : {};
    parsed[key] = now;
    const fresh: Record<string, number> = {};
    for (const [name, at] of Object.entries(parsed)) {
      if (now - at < 24 * 60 * 60 * 1000) fresh[name] = at;
    }
    await saveSettings(env, { [COOLDOWN_KEY]: JSON.stringify(fresh) });
  } catch (error) {
    console.warn("notify cooldown write failed", error);
  }
}

async function recordNotice(env: Env, title: string, body: string, status: string, detail: string): Promise<void> {
  try {
    await env.DB.prepare(
      "INSERT INTO system_notice (title, body, status, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
    )
      .bind(title.slice(0, 200), body.slice(0, 2000), status, detail.slice(0, 2000), utcNowIso())
      .run();
  } catch (error) {
    console.error("notice log skipped", error);
  }
}

export async function reportProblem(
  env: Env,
  input: { title: string; body: string; url?: string; key?: string; force?: boolean },
): Promise<string> {
  const title = input.title.trim() || "系统异常";
  const body = input.body.trim() || title;
  const key = input.key || title;
  if (!input.force && (await cooledDown(env, key))) return "同类通知 5 分钟内已发送，本次跳过";

  const config = await notifyConfig(env);
  if (!config.token) {
    await recordNotice(env, title, body, "skipped", "尚未配置通知令牌");
    return "尚未配置通知令牌";
  }

  const page = input.url || (webhookBase(env) ? `${webhookBase(env)}/admin/notices` : "");
  let status = "failed";
  let detail = "";
  try {
    const response = await fetch(config.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "TelegramCustomerService/1.0",
      },
      body: JSON.stringify({ title, body, url: page }),
    });
    const raw = await response.text();
    detail = raw.slice(0, 2000);
    if (response.status === 207) status = "partial";
    else if (response.ok) status = "success";
    else status = "failed";
    if (!response.ok && response.status !== 207) {
      detail = detail || `HTTP ${response.status}`;
    }
  } catch (error) {
    detail = errorText(error);
    status = "failed";
  }

  await markSent(env, key);
  await recordNotice(env, title, body, status, detail);
  if (status === "success") return "通知已发送";
  if (status === "partial") return "通知已发送，部分渠道失败";
  return `通知发送失败：${detail.slice(0, 180) || "网关没有返回原因"}`;
}
