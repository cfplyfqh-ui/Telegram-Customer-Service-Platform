import { GrammyError, HttpError } from "grammy";

const KNOWN: Record<string, string> = {
  "The chat is not a forum":
    "客服群组未开启话题功能。请在群组设置中开启「话题」后重试，或联系系统创建者更新群组配置。",
  CHAT_WRITE_FORBIDDEN: "机器人在客服群组中没有发送消息权限，请检查管理员权限。",
  "Not enough rights to create a topic": "机器人没有「管理话题」权限，请在群组管理员设置中开启。",
  "Group migrated to supergroup": "群组已升级，请使用新的 group_id 重新 /create。",
  "Flood control exceeded": "发送过于频繁，请稍后再试。",
};

export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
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

export async function setWebhook(token: string, url: string, secret: string): Promise<void> {
  const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url,
      secret_token: secret,
      drop_pending_updates: false,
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
  return "尚未配置 WEBHOOK_BASE_URL。请先在 Workers 绑定域名，把 Secret 设为 https://你的域名，然后再执行一次。";
}
