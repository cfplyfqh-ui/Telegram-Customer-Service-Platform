import { createApp } from "./http";
import type { Env } from "./env";
import { reportProblem } from "./notify";
import { handleBroadcastMessage, handleDelayMessage } from "./queue/consumer";
import { errorText } from "./telegram";
import type { BroadcastMessage, DelayMessage } from "./queue/types";

const app = createApp();

export default {
  fetch: app.fetch,
  async queue(batch, env) {
    for (const message of batch.messages) {
      try {
        if (batch.queue === "telegram-bot-broadcast") {
          await handleBroadcastMessage(message.body as BroadcastMessage, env);
        } else {
          await handleDelayMessage(message.body as DelayMessage, env);
        }
        message.ack();
      } catch (error) {
        console.error("queue message failed", batch.queue, error);
        await reportProblem(env, {
          title: "后台任务失败",
          body: `${batch.queue}：${errorText(error)}`,
          key: `queue:${batch.queue}`,
        });
        message.retry();
      }
    }
  },
} satisfies ExportedHandler<Env>;
