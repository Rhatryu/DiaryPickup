import { Bot, type ApiClientOptions, type BotConfig, type Context } from "grammy";
import type { Message, Update } from "grammy/types";
import {
  appendHistory,
  type ChatHistoryEntry,
} from "./history.js";

export type TelegramBotMe = Awaited<ReturnType<Bot["api"]["getMe"]>>;
type GrammyAbortSignal = Parameters<Bot["api"]["getMe"]>[0];

function toGrammySignal(signal?: AbortSignal): GrammyAbortSignal {
  return signal as unknown as GrammyAbortSignal;
}

export interface CreateTelegramBotOptions {
  apiRoot?: string;
  client?: ApiClientOptions;
  botInfo?: BotConfig<Context>["botInfo"];
}

export interface VerifiedBotInfo {
  id: number;
  isBot: boolean;
  firstName: string;
  username?: string;
  raw: TelegramBotMe;
}

export interface SendTelegramMessageOptions {
  recordHistory?: boolean;
  historyFilePath?: string;
  sender?: string;
  signal?: AbortSignal;
}

export interface SentTelegramMessageResult {
  messageId: number;
  chatId: string;
  text: string;
  timestamp: string;
  historyEntry?: ChatHistoryEntry;
}

export interface FetchRecentUpdatesOptions {
  offset?: number;
  limit?: number;
  timeoutSec?: number;
  chatId?: string | number;
  recordHistory?: boolean;
  historyFilePath?: string;
  acknowledge?: boolean;
  signal?: AbortSignal;
}

export interface FetchRecentUpdatesResult {
  updates: Update[];
  entries: ChatHistoryEntry[];
  nextOffset?: number;
}

export interface WaitForNextTextMessageOptions {
  chatId?: string | number;
  offset?: number;
  timeoutMs?: number;
  pollTimeoutSec?: number;
  minUnixDate?: number;
  recordHistory?: boolean;
  historyFilePath?: string;
  acknowledge?: boolean;
  signal?: AbortSignal;
}

export interface WaitForNextTextMessageResult {
  matched: ChatHistoryEntry | null;
  timedOut: boolean;
  nextOffset?: number;
}

/**
 * 建立 grammy Bot 實例，參考 openclaw/openclaw extensions/telegram 支援自訂 apiRoot 與 client options。
 */
export function createTelegramBot(
  token: string,
  options: CreateTelegramBotOptions = {},
): Bot {
  const clientOptions: ApiClientOptions = {
    sensitiveLogs: false,
    ...options.client,
  };

  if (options.apiRoot) {
    clientOptions.apiRoot = options.apiRoot.replace(/\/+$/, "");
  }

  return new Bot(token, {
    client: clientOptions,
    ...(options.botInfo ? { botInfo: options.botInfo } : {}),
  });
}

/**
 * 透過 getMe() 驗證 Bot Token 與 Telegram Bot API 連線是否正常。
 */
export async function verifyTelegramConnection(
  bot: Bot,
  signal?: AbortSignal,
): Promise<VerifiedBotInfo> {
  const me = await bot.api.getMe(toGrammySignal(signal));
  return {
    id: me.id,
    isBot: me.is_bot,
    firstName: me.first_name,
    username: me.username,
    raw: me,
  };
}

function formatSenderName(message: Message): string {
  const from = message.from;
  if (!from) {
    return "unknown";
  }
  if (from.username) {
    return `@${from.username}`;
  }
  const fullName = [from.first_name, from.last_name]
    .filter((part): part is string => Boolean(part))
    .join(" ");
  return fullName || `user:${from.id}`;
}

function toIncomingHistoryEntry(
  update: Update,
): ChatHistoryEntry | null {
  const message = update.message;
  if (!message || typeof message.text !== "string") {
    return null;
  }

  const timestamp =
    typeof message.date === "number"
      ? new Date(message.date * 1000).toISOString()
      : new Date().toISOString();

  return {
    timestamp,
    direction: "incoming",
    chatId: String(message.chat.id),
    messageId: message.message_id,
    sender: formatSenderName(message),
    text: message.text,
    updateId: update.update_id,
  };
}

function createTimedAbortSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();

  const onParentAbort = (): void => {
    controller.abort(parentSignal?.reason);
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    controller.abort(new Error(`Telegram polling timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  // 避免未清理的 timer 阻止 Node 結束，但仍會在 cleanup 中明確 clearTimeout
  timer.unref?.();

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener("abort", onParentAbort);
      }
    },
  };
}

/**
 * 發送文字訊息至指定 Telegram chatId，回傳 message_id，並預設寫入本地對話紀錄。
 */
export async function sendTelegramMessage(
  bot: Bot,
  chatId: string | number,
  text: string,
  options: SendTelegramMessageOptions = {},
): Promise<SentTelegramMessageResult> {
  const sent = await bot.api.sendMessage(
    chatId,
    text,
    undefined,
    toGrammySignal(options.signal),
  );
  const timestamp =
    typeof sent.date === "number"
      ? new Date(sent.date * 1000).toISOString()
      : new Date().toISOString();

  const resolvedChatId = String(sent.chat.id);
  const sender =
    options.sender ??
    (sent.from?.username
      ? `@${sent.from.username}`
      : sent.from?.first_name ?? "bot");

  const entry: ChatHistoryEntry = {
    timestamp,
    direction: "outgoing",
    chatId: resolvedChatId,
    messageId: sent.message_id,
    sender,
    text,
  };

  const shouldRecord = options.recordHistory ?? true;
  if (shouldRecord) {
    await appendHistory(entry, { filePath: options.historyFilePath });
  }

  return {
    messageId: sent.message_id,
    chatId: resolvedChatId,
    text,
    timestamp,
    ...(shouldRecord ? { historyEntry: entry } : {}),
  };
}

/**
 * 執行單次 getUpdates 拉取（可設 timeoutSec=0 立即回傳，或 >0 執行單次 Long Polling）。
 * 若收到的更新包含文字訊息，預設會寫入本地對話紀錄。
 */
export async function fetchRecentUpdatesOnce(
  bot: Bot,
  options: FetchRecentUpdatesOptions = {},
): Promise<FetchRecentUpdatesResult> {
  const timeoutSec = Math.max(0, Math.floor(options.timeoutSec ?? 0));
  const limit = options.limit ?? 50;
  const hardTimeoutMs = Math.max(5_000, (timeoutSec + 5) * 1000);
  const { signal, cleanup } = createTimedAbortSignal(hardTimeoutMs, options.signal);

  try {
    const updates = await bot.api.getUpdates(
      {
        ...(options.offset !== undefined ? { offset: options.offset } : {}),
        limit,
        timeout: timeoutSec,
        allowed_updates: ["message"],
      },
      toGrammySignal(signal),
    );

    const targetChatId =
      options.chatId !== undefined ? String(options.chatId) : undefined;

    const entries: ChatHistoryEntry[] = [];
    let maxUpdateId: number | undefined;

    for (const update of updates) {
      if (maxUpdateId === undefined || update.update_id > maxUpdateId) {
        maxUpdateId = update.update_id;
      }
      const entry = toIncomingHistoryEntry(update);
      if (!entry) continue;
      if (targetChatId !== undefined && entry.chatId !== targetChatId) {
        continue;
      }
      entries.push(entry);
    }

    const nextOffset = maxUpdateId !== undefined ? maxUpdateId + 1 : options.offset;

    if ((options.recordHistory ?? true) && entries.length > 0) {
      await appendHistory(entries, { filePath: options.historyFilePath });
    }

    if (options.acknowledge && nextOffset !== undefined && updates.length > 0) {
      await bot.api.getUpdates(
        {
          offset: nextOffset,
          limit: 1,
          timeout: 0,
          allowed_updates: ["message"],
        },
        toGrammySignal(signal),
      );
    }

    return {
      updates,
      entries,
      nextOffset,
    };
  } finally {
    cleanup();
  }
}

/**
 * 透過受控的 Long Polling 等待下一則符合條件的新文字訊息，收到或超時即乾淨結束，不殘留連線或計時器。
 */
export async function waitForNextTextMessage(
  bot: Bot,
  options: WaitForNextTextMessageOptions = {},
): Promise<WaitForNextTextMessageResult> {
  const timeoutMs = Math.max(100, options.timeoutMs ?? 20_000);
  const maxPollSec = Math.max(1, Math.floor(options.pollTimeoutSec ?? 5));
  const targetChatId =
    options.chatId !== undefined ? String(options.chatId) : undefined;
  const deadline = Date.now() + timeoutMs;
  let currentOffset = options.offset;

  const { signal, cleanup } = createTimedAbortSignal(timeoutMs, options.signal);

  try {
    while (Date.now() < deadline && !signal.aborted) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        break;
      }

      const pollSec = Math.min(
        maxPollSec,
        Math.max(0, Math.floor(remainingMs / 1000)),
      );

      let updates: Update[];
      try {
        updates = await bot.api.getUpdates(
          {
            ...(currentOffset !== undefined ? { offset: currentOffset } : {}),
            limit: 20,
            timeout: pollSec,
            allowed_updates: ["message"],
          },
          toGrammySignal(signal),
        );
      } catch (err) {
        if (signal.aborted && !options.signal?.aborted) {
          return {
            matched: null,
            timedOut: true,
            nextOffset: currentOffset,
          };
        }
        throw err;
      }

      let matched: ChatHistoryEntry | null = null;
      const recordedEntries: ChatHistoryEntry[] = [];

      for (const update of updates) {
        currentOffset =
          currentOffset === undefined
            ? update.update_id + 1
            : Math.max(currentOffset, update.update_id + 1);

        const entry = toIncomingHistoryEntry(update);
        if (!entry) continue;

        if (targetChatId !== undefined && entry.chatId !== targetChatId) {
          continue;
        }

        const msgUnixDate = update.message?.date;
        if (
          options.minUnixDate !== undefined &&
          typeof msgUnixDate === "number" &&
          msgUnixDate < options.minUnixDate
        ) {
          continue;
        }

        recordedEntries.push(entry);
        if (!matched) {
          matched = entry;
        }
      }

      if (recordedEntries.length > 0 && (options.recordHistory ?? true)) {
        await appendHistory(recordedEntries, {
          filePath: options.historyFilePath,
        });
      }

      if (matched) {
        if ((options.acknowledge ?? true) && currentOffset !== undefined) {
          await bot.api
            .getUpdates(
              {
                offset: currentOffset,
                limit: 1,
                timeout: 0,
                allowed_updates: ["message"],
              },
              toGrammySignal(signal),
            )
            .catch(() => undefined);
        }

        return {
          matched,
          timedOut: false,
          nextOffset: currentOffset,
        };
      }

      // 若為非長輪詢或 mock 立即回傳空陣列，小睡片刻避免忙迴圈
      if (updates.length === 0 && pollSec === 0) {
        const sleepMs = Math.min(50, Math.max(0, deadline - Date.now()));
        if (sleepMs > 0) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, sleepMs);
            t.unref?.();
          });
        }
      }
    }

    return {
      matched: null,
      timedOut: true,
      nextOffset: currentOffset,
    };
  } finally {
    cleanup();
  }
}
