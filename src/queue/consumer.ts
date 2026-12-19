import { Bot } from "grammy";
import {
  advanceBroadcastJob,
  addBroadcastDelivery,
  claimMediaJob,
  createDb,
  finishBroadcastJob,
  finishMediaJob,
  getBroadcastJob,
  getCustomer,
  getMediaJob,
  getSystem,
  hasBroadcastDelivery,
  insertMessageMap,
  listMediaParts,
  nextBroadcastCustomers,
  setBroadcastResult,
} from "../db/repo";
import { utcNowIso, type Env } from "../env";
import { retryAfterSeconds } from "../telegram";
import { writeTrainingLog } from "../training";
import { BROADCAST_BATCH_SIZE, type BroadcastMessage, type DelayMessage } from "./types";

export async function handleDelayMessage(message: DelayMessage, env: Env) {
  if (message.type === "delete_message") {
    const system = await getSystem(createDb(env.DB), message.systemId);
    if (!system) return;
    try {
      await new Bot(system.botToken).api.deleteMessage(message.chatId, message.messageId);
    } catch {
      /* The verification prompt may already be gone. */
    }
    return;
  }
  await sendMediaGroup(env, message.jobId);
}

async function sendMediaGroup(env: Env, jobId: number) {
  const db = createDb(env.DB);
  const job = await getMediaJob(db, jobId);
  if (!job || job.status === "done") return;
  const claimed = await claimMediaJob(db, jobId);
  if (!claimed) return;
  try {
    const system = await getSystem(db, job.systemId);
    const parts = await listMediaParts(db, job);
    if (!system || !parts.length || system.paused) {
      await finishMediaJob(db, jobId, "done");
      return;
    }
    const bot = new Bot(system.botToken);
    const messageIds = parts.map((part) => part.messageId);
    if (job.direction === "u2a") {
      const customer = await getCustomer(db, job.systemId, job.fromChatId);
      const threadId = customer?.messageThreadId || undefined;
      const sent = await bot.api.copyMessages(job.targetId, job.fromChatId, messageIds, {
        message_thread_id: threadId,
      });
      for (let index = 0; index < sent.length; index += 1) {
        const sentId = sent[index]?.message_id;
        const part = parts[index];
        if (!sentId || !part) continue;
        await insertMessageMap(db, {
          systemId: job.systemId,
          userChatMessageId: part.messageId,
          groupChatMessageId: sentId,
          userId: job.fromChatId,
        });
        if (threadId) {
          await writeTrainingLog(env, {
            sentAtIso: utcNowIso(),
            botUsername: system.botUsername,
            groupId: system.groupId,
            messageThreadId: threadId,
            messageRole: "customer",
            text: null,
            senderTgUserId: job.fromChatId,
            senderUsername: customer?.tgUsername ?? null,
            mediaGroupId: job.mediaGroupId,
            captionHtml: part.captionHtml,
            uniqueKey: `${part.messageId}-${utcNowIso()}`,
          });
        }
      }
    } else {
      const customer = await getCustomer(db, job.systemId, job.targetId);
      const sent = await bot.api.copyMessages(job.targetId, job.fromChatId, messageIds);
      for (let index = 0; index < sent.length; index += 1) {
        const sentId = sent[index]?.message_id;
        const part = parts[index];
        if (!sentId || !part) continue;
        await insertMessageMap(db, {
          systemId: job.systemId,
          userChatMessageId: sentId,
          groupChatMessageId: part.messageId,
          userId: job.targetId,
        });
        if (customer?.messageThreadId) {
          await writeTrainingLog(env, {
            sentAtIso: utcNowIso(),
            botUsername: system.botUsername,
            groupId: system.groupId,
            messageThreadId: customer.messageThreadId,
            messageRole: "staff",
            text: null,
            senderTgUserId: null,
            senderUsername: null,
            mediaGroupId: job.mediaGroupId,
            captionHtml: part.captionHtml,
            uniqueKey: `${part.messageId}-${utcNowIso()}`,
          });
        }
      }
    }
    await finishMediaJob(db, jobId, "done");
  } catch (error) {
    await finishMediaJob(db, jobId, "pending");
    const wait = retryAfterSeconds(error);
    if (wait !== null) {
      await env.DELAY_QUEUE.send(
        { type: "media_group", jobId },
        { delaySeconds: Math.min(Math.max(wait, 1), 900) },
      );
      return;
    }
    throw error;
  }
}

export async function handleBroadcastMessage(message: BroadcastMessage, env: Env) {
  const db = createDb(env.DB);
  const job = await getBroadcastJob(db, message.jobId);
  if (!job || job.status === "done") return;
  const system = await getSystem(db, job.systemId);
  if (!system || system.paused) {
    await finishBroadcastJob(db, job.id, job.successCount, job.failedCount);
    return;
  }
  const users = await nextBroadcastCustomers(db, job.systemId, job.cursorId, BROADCAST_BATCH_SIZE);
  const bot = new Bot(system.botToken);
  if (!users.length) {
    await finishBroadcastJob(db, job.id, job.successCount, job.failedCount);
    try {
      await bot.api.sendMessage(
        job.fromChatId,
        `群发完成：共 ${job.totalCount} 人，成功 ${job.successCount}，失败 ${job.failedCount}。`,
        job.messageThreadId ? { message_thread_id: job.messageThreadId } : undefined,
      );
    } catch (error) {
      console.warn("Failed to send broadcast summary", error);
    }
    return;
  }

  let success = job.successCount;
  let failed = job.failedCount;
  let cursor = job.cursorId;
  for (const user of users) {
    cursor = user.id;
    if (await hasBroadcastDelivery(db, job.id, user.tgUserId)) continue;
    try {
      await bot.api.copyMessage(user.tgUserId, job.fromChatId, job.messageId);
      await addBroadcastDelivery(db, job.id, user.tgUserId);
      await setBroadcastResult(db, user.id, true);
      success += 1;
    } catch (error) {
      console.warn("broadcast failed", user.tgUserId, error);
      try {
        await addBroadcastDelivery(db, job.id, user.tgUserId);
        await setBroadcastResult(db, user.id, false);
      } catch (writeError) {
        console.warn("broadcast result write failed", writeError);
      }
      failed += 1;
    }
  }
  await advanceBroadcastJob(db, job.id, cursor, success, failed);
  await env.BROADCAST_QUEUE.send({ type: "broadcast_batch", jobId: job.id }, { delaySeconds: 1 });
}
