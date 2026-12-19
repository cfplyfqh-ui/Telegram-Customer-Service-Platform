import { Bot, GrammyError, type Api, type Context } from "grammy";
import type { Message } from "grammy/types";
import type { Env, TgUser } from "../env";
import {
  flagEnabled,
  fullName,
  htmlEscape,
  langCode,
  mentionHtml,
  telegramDateIso,
  utcNowIso,
} from "../env";
import {
  claimOwnerAlert,
  countCustomers,
  createBroadcastJob,
  createDb,
  deleteMediaJob,
  ensureMediaJob,
  findMapByGroupMessage,
  findMapByUserMessage,
  getCustomer,
  getCustomerByThread,
  getForumStatus,
  insertChatLog,
  insertMediaPart,
  insertMessageMap,
  appendPendingMessage,
  clearPendingMessages,
  parsePendingMessages,
  registerServiceCustomer,
  setCustomerThread,
  setForumStatus,
  setLastMessageTime,
  setVerified,
  setVerifyAnswer,
  updateMapGroupMessage,
  updateMapUserMessage,
  userMessageIds,
  type AppDb,
  type ServiceCustomerRow,
  type ServiceSystemRow,
} from "../db/repo";
import { reportProblem } from "../notify";
import { errorText, isDatabaseWriteLimit, isTimeout, isTransient, retryAfterSeconds } from "../telegram";
import { writeTrainingLog } from "../training";

function userFrom(ctx: Context): TgUser | null {
  if (!ctx.from) return null;
  return ctx.from;
}

function reportServiceProblem(env: Env, system: ServiceSystemRow, title: string, error: unknown) {
  return reportProblem(env, {
    title,
    body: `@${system.botUsername}：${errorText(error)}`,
    key: isDatabaseWriteLimit(error) ? "d1-write" : `${title}:${system.id}`,
  });
}

async function safeReply(ctx: Context, text: string, html = false) {
  try {
    await ctx.reply(text, html ? { parse_mode: "HTML" } : undefined);
  } catch (error) {
    console.warn("reply failed", error);
  }
}

export async function notifyOwner(
  env: Env,
  db: AppDb,
  system: ServiceSystemRow,
  title: string,
  detail: string,
  force = false,
) {
  if (!env.PLATFORM_BOT_TOKEN) return;
  const claimed = await claimOwnerAlert(db, system, force);
  if (!claimed) return;
  const text = [
    "⚠️ 客服系统告警",
    `机器人：@${system.botUsername}`,
    `群组：${system.groupId}`,
    `问题：${title}`,
    `原因：${detail}`,
  ].join("\n");
  try {
    await new Bot(env.PLATFORM_BOT_TOKEN).api.sendMessage(system.ownerTgUserId, text);
  } catch (error) {
    console.warn("failed to notify owner", system.id, error);
  }
}

function buildMathQuestion() {
  const left = Math.floor(Math.random() * 11);
  const right = Math.floor(Math.random() * 11);
  const plus = Math.random() < 0.5;
  const correct = plus ? left + right : left - right;
  const question = plus ? `${left} + ${right} = ?` : `${left} - ${right} = ?`;
  const answers = new Set<number>([correct]);
  while (answers.size < 4) answers.add(correct + Math.floor(Math.random() * 11) - 5);
  const list = [...answers];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const swap = list[i];
    list[i] = list[j];
    list[j] = swap;
  }
  return { question, correct, answers: list };
}

async function sendContactCard(ctx: Context, chatId: number, threadId: number, customer: ServiceCustomerRow) {
  const buttons: { text: string; url: string }[][] = [
    [
      {
        text: customer.isPremium ? "🏆 高级会员" : "✈️ 普通会员",
        url: "https://github.com/MiHaKun/Telegram-interactive-bot",
      },
    ],
  ];
  if (customer.tgUsername) {
    buttons.push([{ text: "👤 直接联络", url: `https://t.me/${customer.tgUsername}` }]);
  }
  const markup = { inline_keyboard: buttons };
  const photos = await ctx.api.getUserProfilePhotos(customer.tgUserId);
  const name = customer.firstName || customer.nickname || String(customer.tgUserId);
  if (photos.total_count > 0 && photos.photos[0]?.length) {
    const sizes = photos.photos[0];
    const pic = sizes[sizes.length - 1].file_id;
    await ctx.api.sendPhoto(chatId, pic, {
      caption: `👤 ${mentionHtml(customer.tgUserId, name)}\n\n📱 ${customer.tgUserId}\n\n🔗 @${customer.tgUsername || "无"}`,
      message_thread_id: threadId,
      reply_markup: markup,
      parse_mode: "HTML",
    });
    return;
  }
  await ctx.api.sendContact(chatId, "11111", customer.firstName || name, {
    last_name: customer.lastName || undefined,
    message_thread_id: threadId,
    reply_markup: markup,
  });
}

async function notifyNewCustomer(api: Api, chatId: number, threadId: number) {
  try {
    await api.sendMessage(chatId, "您有新的客户聊天请求，请及时回复。", {
      message_thread_id: threadId,
      parse_mode: "HTML",
    });
  } catch (error) {
    console.warn("Failed to send new topic notification", chatId, threadId, error);
  }
}

async function syncEdited(
  api: Api,
  source: Message,
  targetChatId: number,
  targetMessageId: number,
  extra: { message_thread_id?: number },
): Promise<number | null> {
  try {
    if (source.text != null) {
      await api.editMessageText(targetChatId, targetMessageId, source.text, {
        entities: source.entities,
      });
      return null;
    }
    if (source.caption != null) {
      await api.editMessageCaption(targetChatId, targetMessageId, {
        caption: source.caption,
        caption_entities: source.caption_entities,
      });
      return null;
    }
  } catch (error) {
    if (!(error instanceof GrammyError) || error.error_code !== 400) throw error;
    console.info("edit mapped message failed, recopying", targetChatId, targetMessageId, error.message);
  }
  const sent = await api.copyMessage(targetChatId, source.chat.id, source.message_id, extra);
  return sent.message_id;
}

async function queueMedia(
  env: Env,
  db: AppDb,
  values: {
    systemId: number;
    chatId: number;
    mediaGroupId: string;
    direction: "u2a" | "a2u";
    fromChatId: number;
    targetId: number;
    messageId: number;
    captionHtml: string | null;
  },
) {
  await insertMediaPart(db, {
    systemId: values.systemId,
    chatId: values.chatId,
    messageId: values.messageId,
    mediaGroupId: values.mediaGroupId,
    captionHtml: values.captionHtml,
  });
  const { job, created } = await ensureMediaJob(db, {
    systemId: values.systemId,
    mediaGroupId: values.mediaGroupId,
    direction: values.direction,
    fromChatId: values.fromChatId,
    targetId: values.targetId,
  });
  if (!created) return;
  try {
    await env.DELAY_QUEUE.send({ type: "media_group", jobId: job.id }, { delaySeconds: 5 });
  } catch (error) {
    await deleteMediaJob(db, job.id);
    throw error;
  }
}

export function bindServiceBot(bot: Bot, env: Env, system: ServiceSystemRow) {
  const db = createDb(env.DB);
  const inGroup = (ctx: Context) => ctx.chat?.id === system.groupId;

  bot.callbackQuery(/^math:/, async (ctx) => {
    const parts = ctx.callbackQuery.data.split(":");
    if (parts.length !== 4) {
      await ctx.answerCallbackQuery();
      return;
    }
    const systemId = Number(parts[1]);
    const userId = Number(parts[2]);
    const answer = Number(parts[3]);
    if (systemId !== system.id || ctx.from.id !== userId || !Number.isFinite(answer)) {
      await ctx.answerCallbackQuery();
      return;
    }
    const customer = await getCustomer(db, system.id, ctx.from.id);
    if (!customer || customer.verifyAnswer === null) {
      await ctx.answerCallbackQuery();
      return;
    }
    const lang = langCode(ctx.from);
    if (answer === customer.verifyAnswer) {
      await setVerified(db, customer.id, true);
      const text = lang === "zh" ? env.MATH_RIGHT_ZH : env.MATH_RIGHT_EN;
      await ctx.answerCallbackQuery({ text });
      await ctx.editMessageText(text).catch(() => undefined);
      if (system.paused) {
        await ctx.reply("客服暂时停止接待，请稍后再试。");
        return;
      }
      const fresh = (await getCustomer(db, system.id, ctx.from.id)) ?? { ...customer, verified: true };
      await deliverPendingAfterVerify(ctx, env, db, system, fresh);
      return;
    }
    const text = lang === "zh" ? env.MATH_WRONG_ZH : env.MATH_WRONG_EN;
    await ctx.answerCallbackQuery({ text });
    await ctx.editMessageText(text).catch(() => undefined);
  });

  bot.command("start", async (ctx) => {
    if (ctx.chat?.type !== "private") return;
    const user = userFrom(ctx);
    if (user && ctx.message) {
      await registerServiceCustomer(db, system.id, user, telegramDateIso(ctx.message.date));
    }
    if (system.paused) {
      await ctx.reply("客服暂时停止接待，请稍后再试。");
      return;
    }
    await ctx.reply(env.WELCOME_MESSAGE);
  });

  bot.command("clear", async (ctx) => {
    if (!inGroup(ctx) || !ctx.message?.message_thread_id) return;
    await ctx.api.deleteForumTopic(ctx.chat!.id, ctx.message.message_thread_id);
    if (!flagEnabled(env.DELETE_USER_MESSAGE_ON_CLEAR_CMD)) return;
    const customer = await getCustomerByThread(db, system.id, ctx.message.message_thread_id);
    if (!customer) return;
    const ids = await userMessageIds(db, system.id, customer.tgUserId);
    for (let offset = 0; offset < ids.length; offset += 100) {
      await ctx.api.deleteMessages(customer.tgUserId, ids.slice(offset, offset + 100));
    }
  });

  bot.command("broadcast", async (ctx) => {
    if (!inGroup(ctx) || !ctx.message) return;
    if (system.paused) {
      await ctx.reply("该客服系统已暂停，暂不能群发。", { parse_mode: "HTML" });
      return;
    }
    if (!ctx.message.reply_to_message) {
      await ctx.reply("这条指令需要回复一条消息，被回复的消息将被广播给所有聊过天的用户。", {
        parse_mode: "HTML",
      });
      return;
    }
    const total = await countCustomers(db, system.id);
    if (!total) {
      await ctx.reply("当前没有可群发的用户记录。", { parse_mode: "HTML" });
      return;
    }
    const job = await createBroadcastJob(db, {
      systemId: system.id,
      botUsername: system.botUsername,
      fromChatId: ctx.chat!.id,
      messageId: ctx.message.reply_to_message.message_id,
      messageThreadId: ctx.message.message_thread_id ?? 0,
      totalCount: total,
    });
    await env.BROADCAST_QUEUE.send({ type: "broadcast_batch", jobId: job.id });
    await ctx.reply(`已开始向 ${total} 位用户群发消息，完成后会在此话题回复统计结果。`, {
      parse_mode: "HTML",
    });
  });

  bot.on("edited_message", async (ctx) => {
    if (system.paused) return;
    const msg = ctx.editedMessage;
    if (!msg || msg.media_group_id) return;
    if (ctx.chat?.type === "private") {
      await editU2a(ctx, db, system, msg);
      return;
    }
    if (inGroup(ctx)) await editA2u(ctx, db, system, msg);
  });

  bot.on("message", async (ctx) => {
    if (!ctx.message || ctx.message.text?.startsWith("/")) return;
    if (system.paused) {
      if (ctx.chat?.type === "private") {
        await ctx.reply("客服暂时停止接待，请稍后再试。");
      } else if (
        inGroup(ctx) &&
        ctx.message.message_thread_id &&
        !ctx.message.forum_topic_created &&
        !ctx.message.forum_topic_closed &&
        !ctx.message.forum_topic_reopened
      ) {
        await ctx.reply("该客服系统已暂停，消息未转发。", { parse_mode: "HTML" });
      }
      return;
    }
    if (ctx.chat?.type === "private") {
      await forwardU2a(ctx, env, db, system);
      return;
    }
    if (inGroup(ctx)) await forwardA2u(ctx, env, db, system);
  });

  bot.catch(async (err) => {
    console.error("service handler error", system.botUsername, err.error);
    await reportServiceProblem(env, system, "客服机器人运行异常", err.error);
    if (isTransient(err.error) || !(err.error instanceof GrammyError)) return;
    const detail = errorText(err.error);
    try {
      await err.ctx.reply(`操作失败：${htmlEscape(detail)}`, { parse_mode: "HTML" });
    } catch (replyError) {
      console.warn("service error reply failed", replyError);
    }
    await notifyOwner(env, db, system, "客服机器人运行异常", detail);
  });
}

async function enforceVerification(
  ctx: Context,
  env: Env,
  db: AppDb,
  system: ServiceSystemRow,
  customer: ServiceCustomerRow,
) {
  if (!system.verifyEnabled || customer.verified) return true;
  if (ctx.message) {
    await appendPendingMessage(db, customer, {
      messageId: ctx.message.message_id,
      mediaGroupId: ctx.message.media_group_id,
      text: ctx.message.text || ctx.message.caption || null,
      date: ctx.message.date,
    });
  }
  const { question, correct, answers } = buildMathQuestion();
  await setVerifyAnswer(db, customer.id, correct);
  const tip = langCode(ctx.from) === "zh" ? env.MATH_QUESTION_ZH : env.MATH_QUESTION_EN;
  const keyboard: { text: string; callback_data: string }[][] = [];
  for (let i = 0; i < answers.length; i += 2) {
    keyboard.push(
      answers.slice(i, i + 2).map((answer) => ({
        text: String(answer),
        callback_data: `math:${system.id}:${customer.tgUserId}:${answer}`,
      })),
    );
  }
  const sent = await ctx.reply(`${tip}\n${question}`, { reply_markup: { inline_keyboard: keyboard } });
  await env.DELAY_QUEUE.send(
    {
      type: "delete_message",
      systemId: system.id,
      chatId: sent.chat.id,
      messageId: sent.message_id,
    },
    { delaySeconds: 60 },
  );
  return false;
}

async function enforceRateLimit(
  ctx: Context,
  env: Env,
  db: AppDb,
  system: ServiceSystemRow,
  customer: ServiceCustomerRow,
) {
  if (system.rateLimitSeconds <= 0) return true;
  const now = Math.floor(Date.now() / 1000);
  if (customer.lastMessageTime > now - system.rateLimitSeconds) {
    const text = langCode(ctx.from) === "zh" ? env.RATE_LIMIT_MESSAGE_ZH : env.RATE_LIMIT_MESSAGE_EN;
    await ctx.reply(text);
    return false;
  }
  try {
    await setLastMessageTime(db, customer.id, now);
  } catch (error) {
    console.error("rate limit timestamp skipped", error);
  }
  return true;
}

async function ensureCustomerTopic(
  ctx: Context,
  env: Env,
  db: AppDb,
  system: ServiceSystemRow,
  customer: ServiceCustomerRow,
  user: TgUser,
): Promise<{ threadId: number; createdTopic: boolean } | null> {
  const forum = customer.messageThreadId
    ? await getForumStatus(db, system.id, customer.messageThreadId)
    : null;
  if (forum?.status === "closed") {
    await ctx.reply("客服已经关闭对话。如需联系，请利用其他途径联络客服回复和你的对话。", {
      parse_mode: "HTML",
    });
    return null;
  }

  let threadId = customer.messageThreadId;
  let createdTopic = false;
  if (!threadId) {
    try {
      const topic = await ctx.api.createForumTopic(
        system.groupId,
        `${fullName(user)}|${user.id}`.slice(0, 128),
      );
      threadId = topic.message_thread_id;
      customer.messageThreadId = threadId;
      await setCustomerThread(db, customer.id, threadId);
      await setForumStatus(db, system.id, threadId, "opened", system.groupId);
      createdTopic = true;
      try {
        await sendContactCard(ctx, system.groupId, threadId, { ...customer, messageThreadId: threadId });
      } catch (error) {
        console.warn("contact card failed", error);
      }
    } catch (error) {
      if (error instanceof GrammyError && error.error_code === 400) {
        const detail = errorText(error);
        await ctx.reply(`消息暂时无法送达客服，请稍后再试。\n\n原因：${htmlEscape(detail)}`, {
          parse_mode: "HTML",
        });
        await notifyOwner(env, db, system, "无法为客户创建话题", detail);
        return null;
      }
      throw error;
    }
  }
  return { threadId, createdTopic };
}

async function deliverCustomerMessage(
  ctx: Context,
  env: Env,
  db: AppDb,
  system: ServiceSystemRow,
  customer: ServiceCustomerRow,
  message: {
    chatId: number;
    messageId: number;
    mediaGroupId?: string;
    text?: string | null;
    caption?: string | null;
    date: number;
    replyToMessageId?: number;
  },
  threadId: number,
  createdTopic: boolean,
) {
  if (message.mediaGroupId) {
    try {
      await queueMedia(env, db, {
        systemId: system.id,
        chatId: message.chatId,
        messageId: message.messageId,
        mediaGroupId: message.mediaGroupId,
        captionHtml: message.caption ?? message.text ?? null,
        direction: "u2a",
        fromChatId: customer.tgUserId,
        targetId: system.groupId,
      });
    } catch (error) {
      if (!isDatabaseWriteLimit(error)) throw error;
      await reportServiceProblem(env, system, "相册未能写入数据库", error);
      await ctx.api.copyMessage(system.groupId, message.chatId, message.messageId, { message_thread_id: threadId });
    }
    if (createdTopic) await notifyNewCustomer(ctx.api, system.groupId, threadId);
    return;
  }

  const replyId = message.replyToMessageId
    ? (await findMapByUserMessage(db, system.id, message.replyToMessageId))?.groupChatMessageId
    : undefined;
  const sent = await ctx.api.copyMessage(system.groupId, message.chatId, message.messageId, {
    message_thread_id: threadId,
    reply_to_message_id: replyId,
  });
  try {
    await insertMessageMap(db, {
      systemId: system.id,
      userChatMessageId: message.messageId,
      groupChatMessageId: sent.message_id,
      userId: customer.tgUserId,
    });
    await insertChatLog(db, {
      systemId: system.id,
      messageThreadId: threadId,
      direction: "u2a",
      fromUserId: customer.tgUserId,
      fromUsername: customer.tgUsername,
      messageId: message.messageId,
      messageText: message.text || message.caption || null,
    });
  } catch (error) {
    console.error("u2a record failed after delivery", system.botUsername, error);
    await reportServiceProblem(env, system, "消息已转发但未能写入数据库", error);
  }
  await writeTrainingLog(env, {
    sentAtIso: telegramDateIso(message.date),
    botUsername: system.botUsername,
    groupId: system.groupId,
    messageThreadId: threadId,
    messageRole: "customer",
    text: message.text || message.caption || null,
    senderTgUserId: customer.tgUserId,
    senderUsername: customer.tgUsername,
    uniqueKey: `${message.messageId}-${utcNowIso()}`,
  });
  if (createdTopic) await notifyNewCustomer(ctx.api, system.groupId, threadId);
}

async function deliverPendingAfterVerify(
  ctx: Context,
  env: Env,
  db: AppDb,
  system: ServiceSystemRow,
  customer: ServiceCustomerRow,
) {
  const user = userFrom(ctx);
  if (!user) return;
  const pending = parsePendingMessages(customer.pendingMessageIds);
  if (!pending.length) {
    const tip = langCode(ctx.from) === "zh" ? "现在请发送你的消息内容。" : "Please send your message now.";
    await ctx.reply(tip);
    return;
  }
  const topic = await ensureCustomerTopic(ctx, env, db, system, customer, user);
  if (!topic) return;
  let delivered = 0;
  let first = true;
  for (const item of pending) {
    try {
      await deliverCustomerMessage(
        ctx,
        env,
        db,
        system,
        customer,
        {
          chatId: customer.tgUserId,
          messageId: item.messageId,
          mediaGroupId: item.mediaGroupId,
          text: item.text,
          date: item.date,
        },
        topic.threadId,
        first && topic.createdTopic,
      );
      delivered += 1;
      first = false;
    } catch (error) {
      console.warn("pending message delivery failed", system.botUsername, item.messageId, error);
    }
  }
  await clearPendingMessages(db, customer.id);
  if (!delivered) {
    const tip =
      langCode(ctx.from) === "zh"
        ? "验证已通过，但刚才的消息没能转发。现在请再发送一次你的消息内容。"
        : "Verified, but the previous message could not be forwarded. Please send it again.";
    await ctx.reply(tip);
  }
}

async function forwardU2a(ctx: Context, env: Env, db: AppDb, system: ServiceSystemRow) {
  const msg = ctx.message;
  const user = userFrom(ctx);
  if (!msg || !user) return;
  const customer = await registerServiceCustomer(db, system.id, user, telegramDateIso(msg.date));
  if (!(await enforceVerification(ctx, env, db, system, customer))) return;
  if (!(await enforceRateLimit(ctx, env, db, system, customer))) return;

  const latest = (await getCustomer(db, system.id, user.id)) ?? customer;
  if (parsePendingMessages(latest.pendingMessageIds).length) {
    await deliverPendingAfterVerify(ctx, env, db, system, latest);
  }

  const topic = await ensureCustomerTopic(ctx, env, db, system, customer, user);
  if (!topic) return;

  try {
    await deliverCustomerMessage(
      ctx,
      env,
      db,
      system,
      customer,
      {
        chatId: msg.chat.id,
        messageId: msg.message_id,
        mediaGroupId: msg.media_group_id,
        text: msg.text || msg.caption || null,
        caption: msg.caption ?? null,
        date: msg.date,
        replyToMessageId: msg.reply_to_message?.message_id,
      },
      topic.threadId,
      topic.createdTopic,
    );
  } catch (error) {
    await handleU2aError(ctx, env, db, system, customer, error);
  }
}

async function handleU2aError(
  ctx: Context,
  env: Env,
  db: AppDb,
  system: ServiceSystemRow,
  customer: ServiceCustomerRow,
  error: unknown,
) {
  if (retryAfterSeconds(error) !== null) {
    await safeReply(ctx, "发送过于频繁，请稍后再试。", true);
    return;
  }
    if (isTimeout(error)) {
      await reportServiceProblem(env, system, "客户消息发送超时", error);
      await safeReply(ctx, "消息发送超时，请稍候再发一次。如客服仍未收到，请重新发送。", true);
      return;
    }
    if (error instanceof GrammyError && error.error_code === 400) {
      const detail = errorText(error);
      const raw = error.message.toLowerCase();
      if (raw.includes("not a forum") || raw.includes("create a topic")) {
        await reportServiceProblem(env, system, "无法创建客服话题", error);
        await safeReply(ctx, `消息暂时无法送达客服。\n\n原因：${htmlEscape(detail)}`, true);
        await notifyOwner(env, db, system, "消息转发失败", detail);
        return;
      }
    if (flagEnabled(env.DELETE_TOPIC_AS_FOREVER_BAN)) {
      await safeReply(ctx, "发送失败，你的对话已经被客服删除。请联系客服重新打开对话。", true);
    } else {
      await setCustomerThread(db, customer.id, 0);
      await safeReply(ctx, "发送失败，你的对话已经被客服删除。请再发送一条消息用来激活对话。", true);
    }
    return;
  }
  const detail = errorText(error);
  console.error("u2a forward failed", system.botUsername, error);
  await reportServiceProblem(env, system, "客户消息转发失败", error);
  await safeReply(ctx, `发送失败：${htmlEscape(detail)}`, true);
  await notifyOwner(env, db, system, "消息转发异常", detail);
}

async function forwardA2u(ctx: Context, env: Env, db: AppDb, system: ServiceSystemRow) {
  const msg = ctx.message;
  if (!msg?.message_thread_id) return;
  const customer = await getCustomerByThread(db, system.id, msg.message_thread_id);
  if (!customer) return;

  if (msg.forum_topic_created) {
    await setForumStatus(db, system.id, msg.message_thread_id, "opened", msg.chat.id);
    return;
  }
  if (msg.forum_topic_closed) {
    await ctx.api.sendMessage(customer.tgUserId, "对话已经结束。对方已经关闭了对话。你的留言将被忽略。");
    await setForumStatus(db, system.id, msg.message_thread_id, "closed", msg.chat.id);
    return;
  }
  if (msg.forum_topic_reopened) {
    await ctx.api.sendMessage(customer.tgUserId, "对方重新打开了对话。可以继续对话了。");
    await setForumStatus(db, system.id, msg.message_thread_id, "opened", msg.chat.id);
    return;
  }
  const forum = await getForumStatus(db, system.id, msg.message_thread_id);
  if (forum?.status === "closed") {
    await safeReply(ctx, "对话已经结束。希望和对方联系，需要打开对话。", true);
    return;
  }

  try {
    if (msg.media_group_id) {
      try {
        await queueMedia(env, db, {
          systemId: system.id,
          chatId: msg.chat.id,
          messageId: msg.message_id,
          mediaGroupId: msg.media_group_id,
          captionHtml: msg.caption ?? null,
          direction: "a2u",
          fromChatId: msg.chat.id,
          targetId: customer.tgUserId,
        });
      } catch (error) {
        if (!isDatabaseWriteLimit(error)) throw error;
        await reportServiceProblem(env, system, "相册未能写入数据库", error);
        await ctx.api.copyMessage(customer.tgUserId, msg.chat.id, msg.message_id);
      }
      return;
    }
    const replyId = msg.reply_to_message
      ? (await findMapByGroupMessage(db, system.id, msg.reply_to_message.message_id))?.userChatMessageId
      : undefined;
    const sent = await ctx.api.copyMessage(customer.tgUserId, msg.chat.id, msg.message_id, {
      reply_to_message_id: replyId,
    });
    try {
      await insertMessageMap(db, {
        systemId: system.id,
        userChatMessageId: sent.message_id,
        groupChatMessageId: msg.message_id,
        userId: customer.tgUserId,
      });
      await insertChatLog(db, {
        systemId: system.id,
        messageThreadId: msg.message_thread_id,
        direction: "a2u",
        fromUserId: ctx.from?.id ?? null,
        fromUsername: ctx.from?.username ?? null,
        messageId: msg.message_id,
        messageText: msg.text || msg.caption || null,
      });
    } catch (error) {
      console.error("a2u record failed after delivery", system.botUsername, error);
      await reportServiceProblem(env, system, "消息已转发但未能写入数据库", error);
    }
    await writeTrainingLog(env, {
      sentAtIso: telegramDateIso(msg.date),
      botUsername: system.botUsername,
      groupId: system.groupId,
      messageThreadId: msg.message_thread_id,
      messageRole: "staff",
      text: msg.text || msg.caption || null,
      senderTgUserId: ctx.from?.id ?? null,
      senderUsername: ctx.from?.username ?? null,
      uniqueKey: `${msg.message_id}-${utcNowIso()}`,
    });
  } catch (error) {
    if (retryAfterSeconds(error) !== null) {
      await safeReply(ctx, "发送过于频繁，请稍后再试。", true);
      return;
    }
    console.error("a2u forward failed", system.botUsername, error);
    await reportServiceProblem(env, system, "客服回复转发失败", error);
    await safeReply(ctx, `发送失败: ${errorText(error)}\n`, true);
  }
}

async function editU2a(ctx: Context, db: AppDb, system: ServiceSystemRow, msg: Message) {
  const mapped = await findMapByUserMessage(db, system.id, msg.message_id);
  if (!mapped) return;
  const customer = await getCustomer(db, system.id, mapped.userId);
  const extra = customer?.messageThreadId ? { message_thread_id: customer.messageThreadId } : {};
  try {
    const newId = await syncEdited(ctx.api, msg, system.groupId, mapped.groupChatMessageId, extra);
    if (newId) await updateMapGroupMessage(db, mapped.id, newId);
  } catch (error) {
    if (retryAfterSeconds(error) !== null) return;
    console.warn("u2a sync edit failed", system.botUsername, error);
  }
}

async function editA2u(ctx: Context, db: AppDb, system: ServiceSystemRow, msg: Message) {
  if (!msg.message_thread_id) return;
  const mapped = await findMapByGroupMessage(db, system.id, msg.message_id);
  if (!mapped) return;
  try {
    const newId = await syncEdited(ctx.api, msg, mapped.userId, mapped.userChatMessageId, {});
    if (newId) await updateMapUserMessage(db, mapped.id, newId);
  } catch (error) {
    if (retryAfterSeconds(error) !== null) return;
    console.warn("a2u sync edit failed", system.botUsername, error);
  }
}
