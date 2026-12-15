export interface Env {
  DB: D1Database;
  DELAY_QUEUE: Queue;
  BROADCAST_QUEUE: Queue;
  TRAINING_BUCKET: R2Bucket;
  PLATFORM_BOT_TOKEN?: string;
  WEBHOOK_SECRET_TOKEN?: string;
  WEBHOOK_BASE_URL?: string;
  ADMIN_PASSWORD?: string;
  NOTIFY_GATEWAY_URL?: string;
  NOTIFY_GATEWAY_TOKEN?: string;
  APP_NAME: string;
  WELCOME_MESSAGE: string;
  SUPER_ADMIN_IDS: string;
  SUPER_ADMIN_USERNAMES: string;
  RATE_LIMIT_MESSAGE_ZH: string;
  RATE_LIMIT_MESSAGE_EN: string;
  MATH_QUESTION_ZH: string;
  MATH_QUESTION_EN: string;
  MATH_WRONG_ZH: string;
  MATH_WRONG_EN: string;
  MATH_RIGHT_ZH: string;
  MATH_RIGHT_EN: string;
  PLATFORM_BOT_DESCRIPTION_ZH: string;
  PLATFORM_BOT_DESCRIPTION_EN: string;
  PLATFORM_BOT_BIO: string;
  SERVICE_BOT_DESCRIPTION_TEMPLATE: string;
  DELETE_TOPIC_AS_FOREVER_BAN: string;
  DELETE_USER_MESSAGE_ON_CLEAR_CMD: string;
  MESSAGE_INTERVAL: string;
  TIMEZONE?: string;
}

export const DEFAULT_TIME_ZONE = "Asia/Shanghai";

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("zh-CN", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function timeZoneOffsetMinutes(timeZone: string, date = new Date()): number {
  const zone = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const wall = Date.UTC(value("year"), value("month") - 1, value("day"), value("hour") % 24, value("minute"), value("second"));
  return Math.round((wall - date.getTime()) / 60_000);
}

export function formatInTimeZone(value: string | null | undefined, timeZone: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.replace("T", " ").replace(/\.\d+Z$/, "").replace(/Z$/, "");
  const zone = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")} ${hour}:${get("minute")}:${get("second")}`;
}

export function zonedDayStartIso(timeZone: string, daysAgo: number, now = new Date()): string {
  const offset = timeZoneOffsetMinutes(timeZone, now);
  const wall = new Date(now.getTime() + offset * 60_000);
  const start = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() - daysAgo);
  return new Date(start - offset * 60_000).toISOString();
}

export function zonedDayKey(timeZone: string, daysAgo: number, now = new Date()): string {
  return formatInTimeZone(zonedDayStartIso(timeZone, daysAgo, now), timeZone).slice(0, 10);
}

export function sqliteZoneModifier(timeZone: string, now = new Date()): string {
  const minutes = timeZoneOffsetMinutes(timeZone, now);
  return `${minutes >= 0 ? "+" : "-"}${Math.abs(minutes)} minutes`;
}

export function webhookBase(env: Env): string | null {
  const raw = env.WEBHOOK_BASE_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

export function flagEnabled(value: string | undefined): boolean {
  return value === "TRUE";
}

export function defaultMessageInterval(env: Env): number {
  const parsed = Number.parseInt(env.MESSAGE_INTERVAL || "5", 10);
  return Number.isFinite(parsed) ? parsed : 5;
}

export interface TgUser {
  id: number;
  username?: string;
  first_name: string;
  last_name?: string;
  language_code?: string;
  is_premium?: boolean;
}

export function isSuperAdmin(env: Env, user: { id: number; username?: string }): boolean {
  const ids = (env.SUPER_ADMIN_IDS || "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => /^\d+$/.test(part))
    .map((part) => Number(part));
  if (ids.includes(user.id)) return true;
  const names = (env.SUPER_ADMIN_USERNAMES || "")
    .split(",")
    .map((part) => part.trim().replace(/^@/, "").toLowerCase())
    .filter(Boolean);
  return Boolean(user.username && names.includes(user.username.toLowerCase()));
}

export function fullName(user: { first_name: string; last_name?: string; id?: number }): string {
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  return name || String(user.id ?? "");
}

export function langCode(user: { language_code?: string } | undefined): "zh" | "en" {
  if (user?.language_code?.toLowerCase().startsWith("zh")) return "zh";
  return "en";
}

export function htmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function mentionHtml(userId: number, name: string): string {
  return `<a href="tg://user?id=${userId}">${htmlEscape(name || String(userId))}</a>`;
}

export function utcNowIso(): string {
  return new Date().toISOString();
}

export function telegramDateIso(unixSeconds: number | undefined): string {
  if (!unixSeconds) return utcNowIso();
  return new Date(unixSeconds * 1000).toISOString();
}

const HTML_TAG = /<[^>]+>/g;

export function stripHtml(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.replace(HTML_TAG, "").trim();
  return text || null;
}
