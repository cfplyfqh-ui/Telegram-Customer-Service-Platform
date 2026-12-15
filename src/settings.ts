import type { Env } from "./env";
import { DEFAULT_TIME_ZONE, isValidTimeZone, utcNowIso } from "./env";

const TEXT_KEYS = [
  "WELCOME_MESSAGE",
  "SUPER_ADMIN_IDS",
  "SUPER_ADMIN_USERNAMES",
  "RATE_LIMIT_MESSAGE_ZH",
  "RATE_LIMIT_MESSAGE_EN",
  "MATH_QUESTION_ZH",
  "MATH_QUESTION_EN",
  "MATH_WRONG_ZH",
  "MATH_WRONG_EN",
  "MATH_RIGHT_ZH",
  "MATH_RIGHT_EN",
  "PLATFORM_BOT_DESCRIPTION_ZH",
  "PLATFORM_BOT_DESCRIPTION_EN",
  "PLATFORM_BOT_BIO",
  "SERVICE_BOT_DESCRIPTION_TEMPLATE",
  "DELETE_TOPIC_AS_FOREVER_BAN",
  "DELETE_USER_MESSAGE_ON_CLEAR_CMD",
  "MESSAGE_INTERVAL",
  "WEBHOOK_BASE_URL",
  "TIMEZONE",
] as const;

const SECRET_KEYS = ["PLATFORM_BOT_TOKEN", "WEBHOOK_SECRET_TOKEN"] as const;

export const ADMIN_PASSWORD_HASH = "admin_password_hash";
export const ADMIN_PASSWORD_SALT = "admin_password_salt";

const RUNTIME_KEYS = new Set<string>([...TEXT_KEYS, ...SECRET_KEYS]);

export type SettingMap = Record<string, string>;

let cache: { at: number; map: SettingMap } | null = null;

export function invalidateSettings(): void {
  cache = null;
}

export async function readSettings(env: Env): Promise<SettingMap> {
  const now = Date.now();
  if (cache && now - cache.at < 5000) return cache.map;
  try {
    const result = await env.DB.prepare("SELECT key, value FROM app_setting").all<{
      key: string;
      value: string;
    }>();
    const map: SettingMap = {};
    for (const row of result.results ?? []) map[row.key] = row.value;
    cache = { at: now, map };
    return map;
  } catch (error) {
    console.warn("app_setting unavailable, using environment defaults", error);
    return {};
  }
}

export async function resolveEnv(env: Env): Promise<Env> {
  const settings = await readSettings(env);
  const next: Env = { ...env };
  for (const [key, value] of Object.entries(settings)) {
    if (!RUNTIME_KEYS.has(key)) continue;
    (next as unknown as Record<string, string>)[key] = value;
  }
  return next;
}

export async function saveSettings(env: Env, entries: Record<string, string>): Promise<void> {
  const now = utcNowIso();
  const stmt = env.DB.prepare(
    "INSERT INTO app_setting (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  );
  const batch = Object.entries(entries).map(([key, value]) => stmt.bind(key, value, now));
  if (batch.length) await env.DB.batch(batch);
  invalidateSettings();
}

export function textSettingKeys(): readonly string[] {
  return TEXT_KEYS;
}

export async function configuredTimeZone(env: Env): Promise<string> {
  const settings = await readSettings(env);
  const zone = (settings.TIMEZONE || env.TIMEZONE || DEFAULT_TIME_ZONE).trim();
  return isValidTimeZone(zone) ? zone : DEFAULT_TIME_ZONE;
}

export function secretConfigured(settings: SettingMap, env: Env, key: (typeof SECRET_KEYS)[number]): string {
  if (settings[key]) return "后台";
  if (env[key]) return "环境变量";
  return "未配置";
}
