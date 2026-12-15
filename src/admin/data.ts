import type { Env } from "../env";
import { sqliteZoneModifier, zonedDayKey, zonedDayStartIso } from "../env";
import { configuredTimeZone } from "../settings";

export interface SystemSummary {
  id: number;
  bot_username: string;
  group_id: number;
  owner_tg_user_id: number;
  rate_limit_seconds: number;
  verify_enabled: number;
  webhook_url: string | null;
  created_at: string | null;
  customers: number;
  messages: number;
}

export interface CustomerRow {
  id: number;
  system_id: number;
  bot_username: string | null;
  tg_user_id: number;
  tg_username: string | null;
  first_name: string | null;
  last_name: string | null;
  nickname: string | null;
  is_premium: number | null;
  verified: number;
  message_thread_id: number;
  last_broadcast: string;
  last_chat_at: string | null;
  last_message_time: number;
  created_at: string | null;
}

export interface ChatThread {
  system_id: number;
  message_thread_id: number;
  bot_username: string | null;
  tg_user_id: number | null;
  nickname: string | null;
  tg_username: string | null;
  messages: number;
  last_at: string | null;
}

export interface ChatLine {
  id: number;
  direction: string | null;
  from_user_id: number | null;
  from_username: string | null;
  message_text: string | null;
  created_at: string | null;
}

export interface DashboardData {
  systems: number;
  customers: number;
  platformUsers: number;
  messages: number;
  messagesToday: number;
  messages7d: number;
  verified: number;
  customerMessages: number;
  staffMessages: number;
  days: { day: string; count: number }[];
  bySystem: { id: number; username: string; customers: number; messages: number }[];
}

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function scalar(env: Env, sql: string, ...params: (string | number)[]): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...params)
    .first<{ n: number }>();
  return num(row?.n);
}

export async function loadDashboard(env: Env): Promise<DashboardData> {
  const zone = await configuredTimeZone(env);
  const now = new Date();
  const start7 = zonedDayStartIso(zone, 6, now);
  const startToday = zonedDayStartIso(zone, 0, now);
  const [systems, customers, platformUsers, messages, messagesToday, messages7d, verified, customerMessages, staffMessages] =
    await Promise.all([
      scalar(env, "SELECT COUNT(*) AS n FROM service_system"),
      scalar(env, "SELECT COUNT(*) AS n FROM service_customer"),
      scalar(env, "SELECT COUNT(*) AS n FROM platform_user"),
      scalar(env, "SELECT COUNT(*) AS n FROM forum_chat_log"),
      scalar(env, "SELECT COUNT(*) AS n FROM forum_chat_log WHERE created_at >= ?1", startToday),
      scalar(env, "SELECT COUNT(*) AS n FROM forum_chat_log WHERE created_at >= ?1", start7),
      scalar(env, "SELECT COUNT(*) AS n FROM service_customer WHERE verified = 1"),
      scalar(env, "SELECT COUNT(*) AS n FROM forum_chat_log WHERE direction = 'u2a'"),
      scalar(env, "SELECT COUNT(*) AS n FROM forum_chat_log WHERE direction = 'a2u'"),
    ]);
  const daily = await env.DB.prepare(
    `SELECT strftime('%Y-%m-%d', replace(substr(created_at, 1, 19), 'T', ' '), ?1) AS day, COUNT(*) AS n
     FROM forum_chat_log WHERE created_at >= ?2 GROUP BY day`,
  )
    .bind(sqliteZoneModifier(zone, now), start7)
    .all<{ day: string; n: number }>();
  const counts = new Map((daily.results ?? []).map((row) => [row.day, num(row.n)]));
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = zonedDayKey(zone, 6 - index, now);
    return { day: day.slice(5), count: counts.get(day) ?? 0 };
  });
  const bySystemResult = await env.DB.prepare(
    `SELECT s.id, s.bot_username AS username,
            (SELECT COUNT(*) FROM service_customer c WHERE c.system_id = s.id) AS customers,
            (SELECT COUNT(*) FROM forum_chat_log l WHERE l.system_id = s.id) AS messages
     FROM service_system s
     ORDER BY messages DESC, s.id DESC
     LIMIT 12`,
  ).all<{ id: number; username: string; customers: number; messages: number }>();
  return {
    systems,
    customers,
    platformUsers,
    messages,
    messagesToday,
    messages7d,
    verified,
    customerMessages,
    staffMessages,
    days,
    bySystem: (bySystemResult.results ?? []).map((row) => ({
      id: row.id,
      username: row.username,
      customers: num(row.customers),
      messages: num(row.messages),
    })),
  };
}

export async function listSystemSummaries(env: Env): Promise<SystemSummary[]> {
  const result = await env.DB.prepare(
    `SELECT s.id, s.bot_username, s.group_id, s.owner_tg_user_id, s.rate_limit_seconds, s.verify_enabled,
            s.webhook_url, s.created_at,
            (SELECT COUNT(*) FROM service_customer c WHERE c.system_id = s.id) AS customers,
            (SELECT COUNT(*) FROM forum_chat_log l WHERE l.system_id = s.id) AS messages
     FROM service_system s
     ORDER BY s.id DESC`,
  ).all<SystemSummary>();
  return result.results ?? [];
}

export async function getSystemSummary(env: Env, id: number): Promise<SystemSummary | null> {
  return env.DB.prepare(
    `SELECT s.id, s.bot_username, s.group_id, s.owner_tg_user_id, s.rate_limit_seconds, s.verify_enabled,
            s.webhook_url, s.created_at,
            (SELECT COUNT(*) FROM service_customer c WHERE c.system_id = s.id) AS customers,
            (SELECT COUNT(*) FROM forum_chat_log l WHERE l.system_id = s.id) AS messages
     FROM service_system s WHERE s.id = ?1`,
  )
    .bind(id)
    .first<SystemSummary>();
}

export async function getSystemToken(env: Env, id: number): Promise<{ bot_token: string; bot_username: string } | null> {
  return env.DB.prepare("SELECT bot_token, bot_username FROM service_system WHERE id = ?1")
    .bind(id)
    .first<{ bot_token: string; bot_username: string }>();
}

const PAGE_SIZE = 40;

export function pageSize(): number {
  return PAGE_SIZE;
}

export async function listCustomers(
  env: Env,
  options: { q: string; systemId: number; page: number },
): Promise<{ rows: CustomerRow[]; total: number }> {
  const like = `%${options.q.replaceAll("%", "")}%`;
  const numeric = /^\d+$/.test(options.q) ? Number(options.q) : -1;
  const where = `WHERE (?1 = 0 OR c.system_id = ?1)
    AND (?2 = '' OR c.tg_user_id = ?3 OR ifnull(c.tg_username, '') LIKE ?4 OR ifnull(c.nickname, '') LIKE ?4 OR ifnull(c.first_name, '') LIKE ?4)`;
  const total = await scalar(
    env,
    `SELECT COUNT(*) AS n FROM service_customer c ${where}`,
    options.systemId,
    options.q,
    numeric,
    like,
  );
  const result = await env.DB.prepare(
    `SELECT c.id, c.system_id, s.bot_username, c.tg_user_id, c.tg_username, c.first_name, c.last_name, c.nickname,
            c.is_premium, c.verified, c.message_thread_id, c.last_broadcast, c.last_chat_at, c.last_message_time, c.created_at
     FROM service_customer c
     LEFT JOIN service_system s ON s.id = c.system_id
     ${where}
     ORDER BY c.last_chat_at DESC, c.id DESC
     LIMIT ?5 OFFSET ?6`,
  )
    .bind(options.systemId, options.q, numeric, like, PAGE_SIZE, options.page * PAGE_SIZE)
    .all<CustomerRow>();
  return { rows: result.results ?? [], total };
}

export async function getCustomerDetail(env: Env, id: number): Promise<CustomerRow | null> {
  return env.DB.prepare(
    `SELECT c.id, c.system_id, s.bot_username, c.tg_user_id, c.tg_username, c.first_name, c.last_name, c.nickname,
            c.is_premium, c.verified, c.message_thread_id, c.last_broadcast, c.last_chat_at, c.last_message_time, c.created_at
     FROM service_customer c
     LEFT JOIN service_system s ON s.id = c.system_id
     WHERE c.id = ?1`,
  )
    .bind(id)
    .first<CustomerRow>();
}

export async function listPlatformUsers(env: Env, page: number): Promise<{ rows: { id: number; tg_user_id: number; tg_username: string | null; created_at: string | null }[]; total: number }> {
  const total = await scalar(env, "SELECT COUNT(*) AS n FROM platform_user");
  const result = await env.DB.prepare(
    "SELECT id, tg_user_id, tg_username, created_at FROM platform_user ORDER BY id DESC LIMIT ?1 OFFSET ?2",
  )
    .bind(PAGE_SIZE, page * PAGE_SIZE)
    .all<{ id: number; tg_user_id: number; tg_username: string | null; created_at: string | null }>();
  return { rows: result.results ?? [], total };
}

export async function listThreads(
  env: Env,
  options: { systemId: number; page: number },
): Promise<{ rows: ChatThread[]; total: number }> {
  const where = "WHERE (?1 = 0 OR l.system_id = ?1)";
  const totalRow = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM (SELECT 1 FROM forum_chat_log l ${where} GROUP BY l.system_id, l.message_thread_id)`,
  )
    .bind(options.systemId)
    .first<{ n: number }>();
  const result = await env.DB.prepare(
    `SELECT l.system_id, l.message_thread_id, s.bot_username, c.tg_user_id, c.nickname, c.tg_username,
            COUNT(*) AS messages, MAX(l.created_at) AS last_at
     FROM forum_chat_log l
     LEFT JOIN service_system s ON s.id = l.system_id
     LEFT JOIN service_customer c ON c.system_id = l.system_id AND c.message_thread_id = l.message_thread_id
     ${where}
     GROUP BY l.system_id, l.message_thread_id
     ORDER BY last_at DESC
     LIMIT ?2 OFFSET ?3`,
  )
    .bind(options.systemId, PAGE_SIZE, options.page * PAGE_SIZE)
    .all<ChatThread>();
  return { rows: result.results ?? [], total: num(totalRow?.n) };
}

export async function listThreadMessages(env: Env, systemId: number, threadId: number): Promise<ChatLine[]> {
  const result = await env.DB.prepare(
    `SELECT id, direction, from_user_id, from_username, message_text, created_at
     FROM forum_chat_log
     WHERE system_id = ?1 AND message_thread_id = ?2
     ORDER BY id ASC
     LIMIT 500`,
  )
    .bind(systemId, threadId)
    .all<ChatLine>();
  return result.results ?? [];
}
