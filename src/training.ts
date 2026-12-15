import type { Env } from "./env";
import { stripHtml } from "./env";

export interface TrainingRecord {
  sent_at: string;
  bot_username: string;
  group_id: number;
  message_thread_id: number;
  message_role: string;
  text: string | null;
  sender_tg_user_id: number | null;
  sender_username: string | null;
  media_group_id?: number | string;
}

export async function writeTrainingLog(
  env: Env,
  input: {
    sentAtIso: string;
    botUsername: string;
    groupId: number;
    messageThreadId: number;
    messageRole: string;
    text: string | null;
    senderTgUserId: number | null;
    senderUsername: string | null;
    mediaGroupId?: string | null;
    captionHtml?: string | null;
    uniqueKey: string;
  },
): Promise<void> {
  try {
    const botUsername = input.botUsername.trim();
    if (!botUsername) return;
    const record: TrainingRecord = {
      sent_at: input.sentAtIso,
      bot_username: botUsername,
      group_id: input.groupId,
      message_thread_id: input.messageThreadId,
      message_role: input.messageRole,
      text: input.text !== null ? input.text : stripHtml(input.captionHtml),
      sender_tg_user_id: input.senderTgUserId,
      sender_username: input.senderUsername,
    };
    if (input.mediaGroupId) record.media_group_id = input.mediaGroupId;
    const key = [
      "training",
      botUsername,
      String(input.groupId),
      String(input.messageThreadId),
      `${input.uniqueKey}.jsonl`,
    ].join("/");
    await env.TRAINING_BUCKET.put(key, `${JSON.stringify(record)}\n`, {
      httpMetadata: { contentType: "application/x-ndjson; charset=utf-8" },
    });
  } catch (error) {
    console.error("training message log write failed", error);
  }
}
