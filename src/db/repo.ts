import { and, asc, eq, gt, sql } from "drizzle-orm";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema";
import {
  broadcastDelivery,
  broadcastJob,
  forumChatLog,
  forumStatus,
  mediaGroupJob,
  mediaGroupMessage,
  messageMap,
  platformUser,
  platformWizard,
  serviceCustomer,
  serviceSystem,
} from "./schema";
import type { TgUser } from "../env";
import { fullName, utcNowIso } from "../env";

export function createDb(d1: D1Database) {
  return drizzle(d1, { schema });
}

export type AppDb = DrizzleD1Database<typeof schema>;
export type ServiceSystemRow = typeof serviceSystem.$inferSelect;
export type ServiceCustomerRow = typeof serviceCustomer.$inferSelect;
export type MediaGroupJobRow = typeof mediaGroupJob.$inferSelect;
export type BroadcastJobRow = typeof broadcastJob.$inferSelect;
export type PlatformWizardRow = typeof platformWizard.$inferSelect;

export async function registerPlatformUser(db: AppDb, user: TgUser): Promise<void> {
  const existing = await db
    .select({ id: platformUser.id })
    .from(platformUser)
    .where(eq(platformUser.tgUserId, user.id))
    .limit(1);
  if (existing.length) return;
  await db.insert(platformUser).values({
    tgUserId: user.id,
    tgUsername: user.username ?? null,
    createdAt: utcNowIso(),
  });
}

export async function listSystems(db: AppDb): Promise<ServiceSystemRow[]> {
  return db.select().from(serviceSystem).orderBy(asc(serviceSystem.id));
}

export async function listSystemsFor(db: AppDb, ownerId: number, all: boolean) {
  const query = db.select().from(serviceSystem);
  const rows = all
    ? await query.orderBy(sql`${serviceSystem.createdAt} desc`)
    : await query
        .where(eq(serviceSystem.ownerTgUserId, ownerId))
        .orderBy(sql`${serviceSystem.createdAt} desc`);
  return rows;
}

export async function getSystem(db: AppDb, id: number) {
  const rows = await db.select().from(serviceSystem).where(eq(serviceSystem.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function getSystemByUsername(db: AppDb, username: string) {
  const rows = await db
    .select()
    .from(serviceSystem)
    .where(eq(serviceSystem.botUsername, username))
    .limit(1);
  return rows[0] ?? null;
}

export async function insertSystem(
  db: AppDb,
  values: {
    ownerTgUserId: number;
    botToken: string;
    botUsername: string;
    groupId: number;
    rateLimitSeconds: number;
    verifyEnabled: boolean;
    webhookUrl: string;
  },
) {
  const rows = await db.insert(serviceSystem).values({ ...values, createdAt: utcNowIso() }).returning();
  return rows[0];
}

export async function deleteSystem(db: AppDb, id: number) {
  await db.delete(serviceSystem).where(eq(serviceSystem.id, id));
}

export async function updateSystemWebhook(db: AppDb, id: number, webhookUrl: string) {
  await db.update(serviceSystem).set({ webhookUrl }).where(eq(serviceSystem.id, id));
}

export async function updateSystemRate(db: AppDb, id: number, seconds: number) {
  await db
    .update(serviceSystem)
    .set({ rateLimitSeconds: Math.max(seconds, 0) })
    .where(eq(serviceSystem.id, id));
}

export async function updateSystemVerify(db: AppDb, id: number, enabled: boolean) {
  await db.update(serviceSystem).set({ verifyEnabled: enabled }).where(eq(serviceSystem.id, id));
}

export async function updateSystemPaused(db: AppDb, id: number, paused: boolean) {
  await db.update(serviceSystem).set({ paused }).where(eq(serviceSystem.id, id));
}

export async function getWizard(db: AppDb, tgUserId: number) {
  const rows = await db.select().from(platformWizard).where(eq(platformWizard.tgUserId, tgUserId)).limit(1);
  return rows[0] ?? null;
}

export async function saveWizard(
  db: AppDb,
  values: {
    tgUserId: number;
    flow: string;
    step: string;
    payload: string;
    expiresAt: string;
  },
) {
  const updatedAt = utcNowIso();
  await db
    .insert(platformWizard)
    .values({ ...values, updatedAt })
    .onConflictDoUpdate({
      target: platformWizard.tgUserId,
      set: {
        flow: values.flow,
        step: values.step,
        payload: values.payload,
        updatedAt,
        expiresAt: values.expiresAt,
      },
    });
}

export async function clearWizard(db: AppDb, tgUserId: number) {
  await db.delete(platformWizard).where(eq(platformWizard.tgUserId, tgUserId));
}

export async function claimOwnerAlert(db: AppDb, system: ServiceSystemRow, force: boolean) {
  const now = Math.floor(Date.now() / 1000);
  if (!force && now - system.ownerAlertAt < 300) return false;
  await db.update(serviceSystem).set({ ownerAlertAt: now }).where(eq(serviceSystem.id, system.id));
  return true;
}

export async function registerServiceCustomer(
  db: AppDb,
  systemId: number,
  user: TgUser,
  chatAtIso: string,
): Promise<ServiceCustomerRow> {
  const nickname = fullName(user);
  const existing = await db
    .select()
    .from(serviceCustomer)
    .where(and(eq(serviceCustomer.systemId, systemId), eq(serviceCustomer.tgUserId, user.id)))
    .limit(1);
  if (existing[0]) {
    const next: ServiceCustomerRow = {
      ...existing[0],
      firstName: user.first_name,
      lastName: user.last_name ?? null,
      tgUsername: user.username ?? null,
      isPremium: user.is_premium ?? null,
      nickname,
      lastChatAt: chatAtIso,
    };
    try {
      await db
        .update(serviceCustomer)
        .set({
          firstName: next.firstName,
          lastName: next.lastName,
          tgUsername: next.tgUsername,
          isPremium: next.isPremium,
          nickname: next.nickname,
          lastChatAt: next.lastChatAt,
          updatedAt: utcNowIso(),
        })
        .where(eq(serviceCustomer.id, existing[0].id));
    } catch (error) {
      console.error("customer update skipped", error);
    }
    return next;
  }
  const rows = await db
    .insert(serviceCustomer)
    .values({
      systemId,
      tgUserId: user.id,
      tgUsername: user.username ?? null,
      firstName: user.first_name,
      lastName: user.last_name ?? null,
      nickname,
      isPremium: user.is_premium ?? null,
      lastChatAt: chatAtIso,
      createdAt: utcNowIso(),
      updatedAt: utcNowIso(),
    })
    .returning();
  return rows[0];
}

export async function getCustomerByThread(db: AppDb, systemId: number, threadId: number) {
  const rows = await db
    .select()
    .from(serviceCustomer)
    .where(
      and(eq(serviceCustomer.systemId, systemId), eq(serviceCustomer.messageThreadId, threadId)),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function getCustomer(db: AppDb, systemId: number, userId: number) {
  const rows = await db
    .select()
    .from(serviceCustomer)
    .where(and(eq(serviceCustomer.systemId, systemId), eq(serviceCustomer.tgUserId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function setCustomerThread(db: AppDb, customerId: number, threadId: number) {
  await db
    .update(serviceCustomer)
    .set({ messageThreadId: threadId, updatedAt: utcNowIso() })
    .where(eq(serviceCustomer.id, customerId));
}

export async function setVerified(db: AppDb, customerId: number, verified: boolean) {
  await db
    .update(serviceCustomer)
    .set({
      verified,
      verifyAnswer: null,
      updatedAt: utcNowIso(),
    })
    .where(eq(serviceCustomer.id, customerId));
}

export async function setVerifyAnswer(db: AppDb, customerId: number, answer: number) {
  await db
    .update(serviceCustomer)
    .set({ verifyAnswer: answer, updatedAt: utcNowIso() })
    .where(eq(serviceCustomer.id, customerId));
}

export interface PendingCustomerMessage {
  messageId: number;
  mediaGroupId?: string;
  text?: string | null;
  date: number;
}

export function parsePendingMessages(raw: string | null | undefined): PendingCustomerMessage[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as PendingCustomerMessage[];
    if (!Array.isArray(value)) return [];
    return value.filter((item) => Number.isInteger(item?.messageId));
  } catch {
    return [];
  }
}

export async function appendPendingMessage(
  db: AppDb,
  customer: ServiceCustomerRow,
  message: PendingCustomerMessage,
) {
  const pending = parsePendingMessages(customer.pendingMessageIds);
  if (pending.some((item) => item.messageId === message.messageId)) return pending;
  pending.push(message);
  const pendingMessageIds = JSON.stringify(pending.slice(-20));
  await db
    .update(serviceCustomer)
    .set({ pendingMessageIds, updatedAt: utcNowIso() })
    .where(eq(serviceCustomer.id, customer.id));
  customer.pendingMessageIds = pendingMessageIds;
  return pending;
}

export async function clearPendingMessages(db: AppDb, customerId: number) {
  await db
    .update(serviceCustomer)
    .set({ pendingMessageIds: "[]", updatedAt: utcNowIso() })
    .where(eq(serviceCustomer.id, customerId));
}

export async function setLastMessageTime(db: AppDb, customerId: number, unixSeconds: number) {
  await db
    .update(serviceCustomer)
    .set({ lastMessageTime: unixSeconds, updatedAt: utcNowIso() })
    .where(eq(serviceCustomer.id, customerId));
}

export async function getForumStatus(db: AppDb, systemId: number, threadId: number) {
  const rows = await db
    .select()
    .from(forumStatus)
    .where(and(eq(forumStatus.systemId, systemId), eq(forumStatus.messageThreadId, threadId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function setForumStatus(
  db: AppDb,
  systemId: number,
  threadId: number,
  status: "opened" | "closed",
  chatId?: number,
) {
  const existing = await getForumStatus(db, systemId, threadId);
  if (existing) {
    await db.update(forumStatus).set({ status }).where(eq(forumStatus.id, existing.id));
    return;
  }
  await db.insert(forumStatus).values({
    systemId,
    messageThreadId: threadId,
    status,
    chatId: chatId ?? null,
  });
}

export async function findMapByUserMessage(db: AppDb, systemId: number, userMessageId: number) {
  const rows = await db
    .select()
    .from(messageMap)
    .where(
      and(eq(messageMap.systemId, systemId), eq(messageMap.userChatMessageId, userMessageId)),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function findMapByGroupMessage(db: AppDb, systemId: number, groupMessageId: number) {
  const rows = await db
    .select()
    .from(messageMap)
    .where(
      and(eq(messageMap.systemId, systemId), eq(messageMap.groupChatMessageId, groupMessageId)),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function userMessageIds(db: AppDb, systemId: number, userId: number) {
  const rows = await db
    .select({ id: messageMap.userChatMessageId })
    .from(messageMap)
    .where(and(eq(messageMap.systemId, systemId), eq(messageMap.userId, userId)));
  return rows.map((row) => row.id);
}

export async function insertMessageMap(
  db: AppDb,
  values: {
    systemId: number;
    userChatMessageId: number;
    groupChatMessageId: number;
    userId: number;
  },
) {
  await db.insert(messageMap).values(values);
}

export async function updateMapGroupMessage(db: AppDb, id: number, groupMessageId: number) {
  await db
    .update(messageMap)
    .set({ groupChatMessageId: groupMessageId })
    .where(eq(messageMap.id, id));
}

export async function updateMapUserMessage(db: AppDb, id: number, userMessageId: number) {
  await db
    .update(messageMap)
    .set({ userChatMessageId: userMessageId })
    .where(eq(messageMap.id, id));
}

export async function insertChatLog(
  db: AppDb,
  values: {
    systemId: number;
    messageThreadId: number;
    direction: string;
    fromUserId: number | null;
    fromUsername: string | null;
    messageId: number;
    messageText: string | null;
  },
) {
  await db.insert(forumChatLog).values({ ...values, createdAt: utcNowIso() });
}

export async function insertMediaPart(
  db: AppDb,
  values: {
    systemId: number;
    chatId: number;
    messageId: number;
    mediaGroupId: string;
    captionHtml: string | null;
  },
) {
  await db.insert(mediaGroupMessage).values({ ...values, isHeader: false });
}

export async function ensureMediaJob(
  db: AppDb,
  values: {
    systemId: number;
    mediaGroupId: string;
    direction: "u2a" | "a2u";
    fromChatId: number;
    targetId: number;
  },
) {
  const existing = await db
    .select()
    .from(mediaGroupJob)
    .where(
      and(
        eq(mediaGroupJob.systemId, values.systemId),
        eq(mediaGroupJob.mediaGroupId, values.mediaGroupId),
        eq(mediaGroupJob.direction, values.direction),
        eq(mediaGroupJob.fromChatId, values.fromChatId),
      ),
    )
    .limit(1);
  if (existing[0]) return { job: existing[0], created: false };
  try {
    const rows = await db.insert(mediaGroupJob).values({ ...values, createdAt: utcNowIso() }).returning();
    return { job: rows[0], created: true };
  } catch (error) {
    const again = await db
      .select()
      .from(mediaGroupJob)
      .where(
        and(
          eq(mediaGroupJob.systemId, values.systemId),
          eq(mediaGroupJob.mediaGroupId, values.mediaGroupId),
          eq(mediaGroupJob.direction, values.direction),
          eq(mediaGroupJob.fromChatId, values.fromChatId),
        ),
      )
      .limit(1);
    if (again[0]) return { job: again[0], created: false };
    throw error;
  }
}

export async function getMediaJob(db: AppDb, id: number) {
  const rows = await db.select().from(mediaGroupJob).where(eq(mediaGroupJob.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function claimMediaJob(db: AppDb, id: number) {
  const result = await db
    .update(mediaGroupJob)
    .set({ status: "sending" })
    .where(and(eq(mediaGroupJob.id, id), eq(mediaGroupJob.status, "pending")));
  return (result.meta?.changes ?? 0) > 0;
}

export async function finishMediaJob(db: AppDb, id: number, status: "done" | "pending") {
  await db.update(mediaGroupJob).set({ status }).where(eq(mediaGroupJob.id, id));
}

export async function deleteMediaJob(db: AppDb, id: number) {
  await db.delete(mediaGroupJob).where(eq(mediaGroupJob.id, id));
}

export async function listMediaParts(db: AppDb, job: MediaGroupJobRow) {
  const rows = await db
    .select()
    .from(mediaGroupMessage)
    .where(
      and(
        eq(mediaGroupMessage.systemId, job.systemId),
        eq(mediaGroupMessage.mediaGroupId, job.mediaGroupId),
        eq(mediaGroupMessage.chatId, job.fromChatId),
      ),
    );
  return rows.sort((a, b) => a.messageId - b.messageId);
}

export async function countCustomers(db: AppDb, systemId: number) {
  const rows = await db
    .select({ count: sql<number>`count(*)` })
    .from(serviceCustomer)
    .where(eq(serviceCustomer.systemId, systemId));
  return Number(rows[0]?.count ?? 0);
}

export async function createBroadcastJob(
  db: AppDb,
  values: {
    systemId: number;
    botUsername: string;
    fromChatId: number;
    messageId: number;
    messageThreadId: number;
    totalCount: number;
  },
) {
  const rows = await db.insert(broadcastJob).values({ ...values, createdAt: utcNowIso() }).returning();
  return rows[0];
}

export async function getBroadcastJob(db: AppDb, id: number) {
  const rows = await db.select().from(broadcastJob).where(eq(broadcastJob.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function nextBroadcastCustomers(db: AppDb, systemId: number, cursorId: number, limit: number) {
  return db
    .select()
    .from(serviceCustomer)
    .where(and(eq(serviceCustomer.systemId, systemId), gt(serviceCustomer.id, cursorId)))
    .orderBy(asc(serviceCustomer.id))
    .limit(limit);
}

export async function hasBroadcastDelivery(db: AppDb, jobId: number, userId: number) {
  const rows = await db
    .select({ jobId: broadcastDelivery.jobId })
    .from(broadcastDelivery)
    .where(and(eq(broadcastDelivery.jobId, jobId), eq(broadcastDelivery.userId, userId)))
    .limit(1);
  return rows.length > 0;
}

export async function addBroadcastDelivery(db: AppDb, jobId: number, userId: number) {
  await db.insert(broadcastDelivery).values({ jobId, userId });
}

export async function setBroadcastResult(db: AppDb, customerId: number, success: boolean) {
  await db
    .update(serviceCustomer)
    .set({ lastBroadcast: success ? "1" : "0" })
    .where(eq(serviceCustomer.id, customerId));
}

export async function advanceBroadcastJob(
  db: AppDb,
  id: number,
  cursorId: number,
  successCount: number,
  failedCount: number,
) {
  await db
    .update(broadcastJob)
    .set({ cursorId, successCount, failedCount })
    .where(eq(broadcastJob.id, id));
}

export async function finishBroadcastJob(db: AppDb, id: number, successCount: number, failedCount: number) {
  await db
    .update(broadcastJob)
    .set({ status: "done", successCount, failedCount })
    .where(eq(broadcastJob.id, id));
}
