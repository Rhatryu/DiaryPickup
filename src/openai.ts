import OpenAI, { type ClientOptions } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { DEFAULT_OPENAI_MODEL } from "./config.js";
import { readHistory, type ChatHistoryEntry } from "./history.js";

export const DEFAULT_SYSTEM_PROMPT =
  "你是一個協助進行 Telegram 與 OpenAI 串接測試的繁體中文助理。請根據近期對話脈絡，給出簡潔、清楚且有禮貌的回覆。";

export const DEFAULT_FALLBACK_USER_PROMPT =
  "請用繁體中文回覆一則簡短的連線測試成功訊息，確認你已收到這次 OpenAI API 測試請求。";

export interface CreateOpenAIClientOptions {
  apiKey: string;
  baseURL?: string;
  fetch?: ClientOptions["fetch"];
}

export interface ChatCompletionClientLike {
  chat: {
    completions: {
      create(params: {
        model: string;
        messages: ChatCompletionMessageParam[];
        temperature?: number;
      }): Promise<{
        model?: string;
        choices: Array<{
          message?: {
            content?: string | null;
          };
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      }>;
    };
  };
}

export interface BuildChatMessagesOptions {
  systemPrompt?: string;
  userPrompt?: string;
  maxHistoryMessages?: number;
}

export interface GenerateReplyOptions {
  client?: ChatCompletionClientLike;
  apiKey?: string;
  baseURL?: string;
  model?: string;
  historyEntries?: ReadonlyArray<ChatHistoryEntry>;
  historyFilePath?: string;
  chatId?: string | number;
  maxHistoryMessages?: number;
  systemPrompt?: string;
  userPrompt?: string;
  temperature?: number;
}

export interface GenerateReplyResult {
  replyText: string;
  model: string;
  historyCountUsed: number;
  messagesSent: ChatCompletionMessageParam[];
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export function createOpenAIClient(
  options: CreateOpenAIClientOptions,
): OpenAI {
  return new OpenAI({
    apiKey: options.apiKey,
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}

/**
 * 將本地 chat-history.json 紀錄轉為 OpenAI Chat Completions 所需的 messages 陣列。
 */
export function buildChatMessagesFromHistory(
  history: ReadonlyArray<ChatHistoryEntry>,
  options: BuildChatMessagesOptions = {},
): ChatCompletionMessageParam[] {
  const maxHistory = options.maxHistoryMessages ?? 10;
  const recentHistory =
    maxHistory > 0 && history.length > maxHistory
      ? history.slice(history.length - maxHistory)
      : [...history];

  const messages: ChatCompletionMessageParam[] = [
    {
      role: "system",
      content: options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
    },
  ];

  for (const entry of recentHistory) {
    if (entry.direction === "incoming") {
      messages.push({
        role: "user",
        content: `[${entry.sender}] ${entry.text}`,
      });
    } else {
      messages.push({
        role: "assistant",
        content: entry.text,
      });
    }
  }

  const trimmedPrompt = options.userPrompt?.trim();
  if (trimmedPrompt) {
    messages.push({
      role: "user",
      content: trimmedPrompt,
    });
  } else if (recentHistory.length === 0) {
    messages.push({
      role: "user",
      content: DEFAULT_FALLBACK_USER_PROMPT,
    });
  } else if (recentHistory[recentHistory.length - 1]?.direction === "outgoing") {
    messages.push({
      role: "user",
      content: "請根據以上最近對話脈絡，產生一則簡短的繁體中文後續回覆。",
    });
  }

  return messages;
}

/**
 * 讀取近期對話紀錄，呼叫外部 OpenAI API 生成回覆文字。
 */
export async function generateReplyFromHistory(
  options: GenerateReplyOptions,
): Promise<GenerateReplyResult> {
  const client: ChatCompletionClientLike =
    options.client ??
    (() => {
      if (!options.apiKey) {
        throw new Error(
          "缺少 OpenAI client 或 apiKey，無法呼叫 OpenAI API。",
        );
      }
      return createOpenAIClient({
        apiKey: options.apiKey,
        baseURL: options.baseURL,
      });
    })();

  const maxHistoryMessages = options.maxHistoryMessages ?? 10;
  const historyEntries =
    options.historyEntries !== undefined
      ? [...options.historyEntries]
      : await readHistory({
          filePath: options.historyFilePath,
          chatId: options.chatId,
          limit: maxHistoryMessages,
        });

  const usedHistory =
    maxHistoryMessages > 0 && historyEntries.length > maxHistoryMessages
      ? historyEntries.slice(historyEntries.length - maxHistoryMessages)
      : historyEntries;

  const messagesSent = buildChatMessagesFromHistory(usedHistory, {
    systemPrompt: options.systemPrompt,
    userPrompt: options.userPrompt,
    maxHistoryMessages,
  });

  const requestedModel = options.model ?? DEFAULT_OPENAI_MODEL;
  const response = await client.chat.completions.create({
    model: requestedModel,
    messages: messagesSent,
    ...(options.temperature !== undefined
      ? { temperature: options.temperature }
      : {}),
  });

  const replyText = response.choices[0]?.message?.content?.trim();
  if (!replyText) {
    throw new Error("OpenAI API 回傳空的回覆內容，無法發送至 Telegram。");
  }

  return {
    replyText,
    model: response.model ?? requestedModel,
    historyCountUsed: usedHistory.length,
    messagesSent,
    usage: response.usage
      ? {
          promptTokens: response.usage.prompt_tokens,
          completionTokens: response.usage.completion_tokens,
          totalTokens: response.usage.total_tokens,
        }
      : undefined,
  };
}
