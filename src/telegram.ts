import { GrammyError, HttpError } from "grammy";

const KNOWN: Record<string, string> = {
  "The chat is not a forum":
    "客服群组未开启话题功能。请在群组设置中开启「话题」后重试，或联系系统创建者更新群组配置。",
  CHAT_WRITE_FORBIDDEN: "机器人在客服群组中没有发送消息权限，请检查管理员权限。",
  "Not enough rights to create a topic": "机器人没有「管理话题」权限，请在群组管理员设置中开启。",
  "Group migrated to supergroup": "群组已升级，请用新的群组重新创建客服系统。",
  "Flood control exceeded": "发送过于频繁，请稍后再试。",
};

function errorChain(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current === "string") {
      parts.push(current);
      break;
    }
    if (typeof current === "object" && current) {
      const record = current as { message?: unknown; cause?: unknown };
      if (typeof record.message === "string") parts.push(record.message);
      current = record.cause;
      continue;
    }
    parts.push(String(current));
    break;
  }
  return parts.join("\n");
}

export function isDatabaseWriteLimit(error: unknown): boolean {
  return /row write limit|daily write/i.test(errorChain(error));
}

export function errorText(error: unknown): string {
  const message = errorChain(error);
  if (isDatabaseWriteLimit(error)) {
    return "今日数据库写入次数已用完。请等到北京时间 08:00 配额重置，或把 Cloudflare D1 升级到付费计划。";
  }
  for (const [key, text] of Object.entries(KNOWN)) {
    if (message.includes(key)) return text;
  }
  return message;
}

export function retryAfterSeconds(error: unknown): number | null {
  if (error instanceof GrammyError && error.error_code === 429) {
    return error.parameters.retry_after ?? null;
  }
  return null;
}

export function isTimeout(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /timeout|timed out/i.test(message);
}

export function isTransient(error: unknown): boolean {
  if (error instanceof HttpError) return true;
  if (retryAfterSeconds(error) !== null) return true;
  return isTimeout(error);
}

export async function setWebhook(
  token: string,
  url: string,
  secret: string,
  allowedUpdates?: string[],
): Promise<void> {
  const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url,
      secret_token: secret,
      drop_pending_updates: false,
      ...(allowedUpdates ? { allowed_updates: allowedUpdates } : {}),
    }),
  });
  const data = (await response.json()) as { ok?: boolean; description?: string };
  if (!data.ok) throw new Error(data.description || "Webhook 设置失败");
}

export async function deleteWebhook(token: string): Promise<void> {
  await fetch(`https://api.telegram.org/bot${token}/deleteWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ drop_pending_updates: true }),
  });
}

export function missingWebhookMessage(): string {
  return "尚未配置 Webhook 根地址。请在平台设置中填写 https://你的域名，保存后再设置 Webhook。";
}

export function missingWebhookSecretMessage(): string {
  return "尚未配置 Webhook 密钥。请在平台设置的「Webhook 密钥」里填写一串随机字符，保存后再设置 Webhook。";
}
