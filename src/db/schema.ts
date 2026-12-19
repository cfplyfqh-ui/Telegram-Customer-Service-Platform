import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const platformUser = sqliteTable("platform_user", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tgUserId: integer("tg_user_id").notNull().unique(),
  tgUsername: text("tg_username"),
  createdAt: text("created_at"),
});

export const serviceSystem = sqliteTable("service_system", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerTgUserId: integer("owner_tg_user_id").notNull(),
  botToken: text("bot_token").notNull(),
  botUsername: text("bot_username").notNull(),
  groupId: integer("group_id").notNull(),
  rateLimitSeconds: integer("rate_limit_seconds").notNull().default(5),
  verifyEnabled: integer("verify_enabled", { mode: "boolean" }).notNull().default(true),
  paused: integer("paused", { mode: "boolean" }).notNull().default(false),
  webhookUrl: text("webhook_url"),
  ownerAlertAt: integer("owner_alert_at").notNull().default(0),
  createdAt: text("created_at"),
});

export const serviceCustomer = sqliteTable("service_customer", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  systemId: integer("system_id").notNull(),
  tgUserId: integer("tg_user_id").notNull(),
  tgUsername: text("tg_username"),
  firstName: text("first_name"),
  lastName: text("last_name"),
  nickname: text("nickname"),
  isPremium: integer("is_premium", { mode: "boolean" }),
  verified: integer("verified", { mode: "boolean" }).notNull().default(false),
  verifyAnswer: integer("verify_answer"),
  lastMessageTime: integer("last_message_time").notNull().default(0),
  messageThreadId: integer("message_thread_id").notNull().default(0),
  lastBroadcast: text("last_broadcast").notNull().default("-"),
  lastChatAt: text("last_chat_at"),
  pendingMessageIds: text("pending_message_ids").notNull().default("[]"),
  createdAt: text("created_at"),
  updatedAt: text("updated_at"),
});

export const mediaGroupMessage = sqliteTable("media_group_message", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  systemId: integer("system_id").notNull(),
  chatId: integer("chat_id").notNull(),
  messageId: integer("message_id").notNull(),
  mediaGroupId: text("media_group_id").notNull(),
  isHeader: integer("is_header", { mode: "boolean" }).notNull().default(false),
  captionHtml: text("caption_html"),
});

export const mediaGroupJob = sqliteTable("media_group_job", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  systemId: integer("system_id").notNull(),
  mediaGroupId: text("media_group_id").notNull(),
  direction: text("direction").notNull(),
  fromChatId: integer("from_chat_id").notNull(),
  targetId: integer("target_id").notNull(),
  status: text("status").notNull().default("pending"),
  createdAt: text("created_at"),
});

export const forumStatus = sqliteTable("forum_status", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  systemId: integer("system_id").notNull(),
  chatId: integer("chat_id"),
  messageThreadId: integer("message_thread_id").notNull(),
  status: text("status").notNull(),
});

export const messageMap = sqliteTable("message_map", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  systemId: integer("system_id").notNull(),
  userChatMessageId: integer("user_chat_message_id").notNull(),
  groupChatMessageId: integer("group_chat_message_id").notNull(),
  userId: integer("user_id").notNull(),
});

export const forumChatLog = sqliteTable("forum_chat_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  systemId: integer("system_id").notNull(),
  messageThreadId: integer("message_thread_id").notNull(),
  direction: text("direction"),
  fromUserId: integer("from_user_id"),
  fromUsername: text("from_username"),
  messageId: integer("message_id"),
  messageText: text("message_text"),
  createdAt: text("created_at"),
});

export const broadcastJob = sqliteTable("broadcast_job", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  systemId: integer("system_id").notNull(),
  botUsername: text("bot_username").notNull(),
  fromChatId: integer("from_chat_id").notNull(),
  messageId: integer("message_id").notNull(),
  messageThreadId: integer("message_thread_id").notNull().default(0),
  cursorId: integer("cursor_id").notNull().default(0),
  successCount: integer("success_count").notNull().default(0),
  failedCount: integer("failed_count").notNull().default(0),
  totalCount: integer("total_count").notNull().default(0),
  status: text("status").notNull().default("running"),
  createdAt: text("created_at"),
});

export const broadcastDelivery = sqliteTable("broadcast_delivery", {
  jobId: integer("job_id").notNull(),
  userId: integer("user_id").notNull(),
});

export const systemNotice = sqliteTable("system_notice", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  body: text("body").notNull(),
  status: text("status").notNull(),
  detail: text("detail"),
  createdAt: text("created_at").notNull(),
});

export const appSetting = sqliteTable("app_setting", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at"),
});

export const platformWizard = sqliteTable("platform_wizard", {
  tgUserId: integer("tg_user_id").primaryKey(),
  flow: text("flow").notNull(),
  step: text("step").notNull(),
  payload: text("payload").notNull().default("{}"),
  updatedAt: text("updated_at").notNull(),
  expiresAt: text("expires_at").notNull(),
});
