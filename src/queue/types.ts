export type DelayMessage =
  | {
      type: "delete_message";
      systemId: number;
      chatId: number;
      messageId: number;
    }
  | {
      type: "media_group";
      jobId: number;
    };

export type BroadcastMessage = {
  type: "broadcast_batch";
  jobId: number;
};

export const BROADCAST_BATCH_SIZE = 20;
