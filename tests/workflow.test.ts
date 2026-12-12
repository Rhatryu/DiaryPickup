import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { Transformer } from "grammy";
import type { Update } from "grammy/types";
import { readHistory } from "../src/history.js";
import {
  createOpenAIClient,
  generateReplyFromHistory,
  type ChatCompletionClientLike,
} from "../src/openai.js";
import {
  createTelegramBot,
  fetchRecentUpdatesOnce,
  sendTelegramMessage,
  verifyTelegramConnection,
  waitForNextTextMessage,
} from "../src/telegram.js";

describe("end-to-end offline workflow (Telegram + History + OpenAI)", () => {
  let tmpDir: string;

  before(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "tg-openai-workflow-"));
  });

  after(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("verifies bot -> sends message -> polls reply -> generates OpenAI reply -> sends & persists history", async () => {
    const historyFilePath = path.join(tmpDir, "chat-history.json");
    const targetChatId = "778899";

    const sentPayloads: Array<{ chat_id: string | number; text: string }> = [];
    const seenOffsets: Array<number | undefined> = [];
    let nextMessageId = 100;
    let pollCallCount = 0;

    const queuedUpdates: Update[] = [
      {
        update_id: 9001,
        message: {
          message_id: 101,
          date: 1765342860,
          chat: {
            id: Number(targetChatId),
            type: "private",
            first_name: "Tester",
          },
          from: {
            id: Number(targetChatId),
            is_bot: false,
            first_name: "Tester",
            username: "tester_user",
          },
          text: "哈囉，請幫我確認串接是否正常！",
        },
      },
    ];

    const mockTransformer: Transformer = async (_prev, method, payload) => {
      if (method === "getMe") {
        return {
          ok: true,
          result: {
            id: 555000,
            is_bot: true,
            first_name: "DemoBridgeBot",
            username: "demo_bridge_bot",
            can_join_groups: true,
            can_read_all_group_messages: false,
            supports_inline_queries: false,
            can_connect_to_business: false,
            has_main_web_app: false,
          },
        } as never;
      }

      if (method === "sendMessage") {
        const body = payload as { chat_id: string | number; text: string };
        sentPayloads.push({ chat_id: body.chat_id, text: body.text });
        const messageId = nextMessageId;
        nextMessageId += 1;
        return {
          ok: true,
          result: {
            message_id: messageId,
            date: 1765342800 + (sentPayloads.length - 1) * 120,
            chat: {
              id: Number(body.chat_id),
              type: "private",
              first_name: "Tester",
            },
            from: {
              id: 555000,
              is_bot: true,
              first_name: "DemoBridgeBot",
              username: "demo_bridge_bot",
            },
            text: body.text,
          },
        } as never;
      }

      if (method === "getUpdates") {
        const body = payload as { offset?: number };
        seenOffsets.push(body.offset);
        pollCallCount += 1;
        const offset = body.offset ?? 0;
        const remaining = queuedUpdates.filter((u) => u.update_id >= offset);
        return {
          ok: true,
          result: pollCallCount === 1 ? [] : remaining,
        } as never;
      }

      throw new Error(`Unexpected Telegram API method in test: ${method}`);
    };

    // 1. 建立 Bot（驗證自訂 apiRoot 不會造成錯誤）並掛載離線 mock transformer
    const bot = createTelegramBot("555000:TEST_TOKEN_123456", {
      apiRoot: "https://custom-tg-api.example.test/",
    });
    bot.api.config.use(mockTransformer);

    // 2. 驗證連線 (getMe)
    const botInfo = await verifyTelegramConnection(bot);
    assert.equal(botInfo.id, 555000);
    assert.equal(botInfo.username, "demo_bridge_bot");
    assert.equal(botInfo.isBot, true);

    // 3. 發送第一則測試訊息並寫入本地紀錄
    const firstSent = await sendTelegramMessage(
      bot,
      targetChatId,
      "Telegram Bot 連線測試訊息",
      {
        historyFilePath,
        sender: `@${botInfo.username}`,
      },
    );
    assert.equal(firstSent.messageId, 100);
    assert.equal(firstSent.chatId, targetChatId);

    // 4. 透過 Long Polling 接收使用者回覆並寫入本地紀錄
    const waited = await waitForNextTextMessage(bot, {
      chatId: targetChatId,
      timeoutMs: 2_000,
      pollTimeoutSec: 0,
      historyFilePath,
      acknowledge: true,
    });
    assert.equal(waited.timedOut, false);
    assert(waited.matched !== null);
    assert.equal(waited.matched.text, "哈囉，請幫我確認串接是否正常！");
    assert.equal(waited.matched.sender, "@tester_user");
    assert.equal(waited.nextOffset, 9002);
    // 應已呼叫一次 acknowledge getUpdates(offset=9002)
    assert(seenOffsets.includes(9002));

    // 5. 讀取本地對話紀錄，確認已有 outgoing + incoming 兩筆
    const historyBeforeAI = await readHistory({
      filePath: historyFilePath,
      chatId: targetChatId,
    });
    assert.equal(historyBeforeAI.length, 2);
    assert.equal(historyBeforeAI[0]?.direction, "outgoing");
    assert.equal(historyBeforeAI[1]?.direction, "incoming");

    // 6. 呼叫 mock OpenAI client，根據對話紀錄產生回覆
    let capturedModel = "";
    let capturedMessages: Array<{ role: string; content: unknown }> = [];
    const mockOpenAI: ChatCompletionClientLike = {
      chat: {
        completions: {
          async create(params) {
            capturedModel = params.model;
            capturedMessages = params.messages.map((m) => ({
              role: m.role,
              content: m.content,
            }));
            return {
              model: params.model,
              choices: [
                {
                  message: {
                    content: "你好！已收到你的訊息，Telegram 與 OpenAI 串接測試正常。",
                  },
                },
              ],
              usage: {
                prompt_tokens: 42,
                completion_tokens: 20,
                total_tokens: 62,
              },
            };
          },
        },
      },
    };

    const aiReply = await generateReplyFromHistory({
      client: mockOpenAI,
      model: "gpt-4o-mini",
      historyFilePath,
      chatId: targetChatId,
    });

    assert.equal(capturedModel, "gpt-4o-mini");
    assert.equal(aiReply.historyCountUsed, 2);
    assert.equal(aiReply.usage?.totalTokens, 62);
    assert.equal(capturedMessages[0]?.role, "system");
    assert.equal(capturedMessages[1]?.role, "assistant");
    assert.equal(capturedMessages[2]?.role, "user");
    assert.match(String(capturedMessages[2]?.content), /哈囉，請幫我確認串接是否正常/);

    // 7. 將 AI 回覆送回 Telegram 並寫回本地紀錄
    const secondSent = await sendTelegramMessage(
      bot,
      targetChatId,
      aiReply.replyText,
      {
        historyFilePath,
        sender: `@${botInfo.username}`,
      },
    );
    assert.equal(secondSent.messageId, 101);
    assert.equal(sentPayloads.length, 2);
    assert.equal(
      sentPayloads[1]?.text,
      "你好！已收到你的訊息，Telegram 與 OpenAI 串接測試正常。",
    );

    // 8. 驗證最終本地對話紀錄包含完整三筆紀錄
    const finalHistory = await readHistory({
      filePath: historyFilePath,
      chatId: targetChatId,
    });
    assert.equal(finalHistory.length, 3);
    assert.deepEqual(
      finalHistory.map((e) => e.direction),
      ["outgoing", "incoming", "outgoing"],
    );
    assert.equal(
      finalHistory[2]?.text,
      "你好！已收到你的訊息，Telegram 與 OpenAI 串接測試正常。",
    );
  });

  it("exits waitForNextTextMessage cleanly on timeout and supports fetchRecentUpdatesOnce", async () => {
    const historyFilePath = path.join(tmpDir, "timeout-and-fetch.json");

    const bot = createTelegramBot("555000:TEST_TOKEN_123456");
    let mode: "empty" | "with_update" = "empty";

    bot.api.config.use(async (_prev, method) => {
      if (method === "getUpdates") {
        if (mode === "empty") {
          return { ok: true, result: [] } as never;
        }
        return {
          ok: true,
          result: [
            {
              update_id: 3001,
              message: {
                message_id: 77,
                date: 1765343000,
                chat: { id: 888, type: "private", first_name: "Lin" },
                from: { id: 888, is_bot: false, first_name: "Lin" },
                text: "單次拉取測試訊息",
              },
            },
          ],
        } as never;
      }
      throw new Error(`Unexpected method: ${method}`);
    });

    const timedOutResult = await waitForNextTextMessage(bot, {
      chatId: "888",
      timeoutMs: 150,
      pollTimeoutSec: 0,
      historyFilePath,
    });
    assert.equal(timedOutResult.timedOut, true);
    assert.equal(timedOutResult.matched, null);

    mode = "with_update";
    const fetched = await fetchRecentUpdatesOnce(bot, {
      chatId: "888",
      timeoutSec: 0,
      historyFilePath,
    });
    assert.equal(fetched.entries.length, 1);
    assert.equal(fetched.nextOffset, 3002);
    assert.equal(fetched.entries[0]?.text, "單次拉取測試訊息");
  });

  it("exercises the official OpenAI SDK path with a mocked fetch transport", async () => {
    let capturedUrl = "";
    let capturedAuth = "";

    const mockFetch = (async (
      input: unknown,
      init?: { headers?: unknown },
    ) => {
      capturedUrl = typeof input === "string" ? input : String(input);
      const rawHeaders = init?.headers;
      if (rawHeaders instanceof Headers) {
        capturedAuth = rawHeaders.get("authorization") ?? "";
      } else if (rawHeaders && typeof rawHeaders === "object") {
        const record = rawHeaders as Record<string, string | undefined>;
        capturedAuth =
          record.authorization ?? record.Authorization ?? "";
      }

      return new Response(
        JSON.stringify({
          id: "chatcmpl-test-001",
          object: "chat.completion",
          created: 1765343100,
          model: "gpt-4o-mini",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "這是透過官方 OpenAI SDK mock transport 回傳的測試回覆。",
              },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 15,
            completion_tokens: 18,
            total_tokens: 33,
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }) as unknown as NonNullable<
      Parameters<typeof createOpenAIClient>[0]["fetch"]
    >;

    const sdkClient = createOpenAIClient({
      apiKey: "sk-test-sdk-key-1234",
      baseURL: "https://mock-openai.example.test/v1",
      fetch: mockFetch,
    });

    const result = await generateReplyFromHistory({
      client: sdkClient,
      model: "gpt-4o-mini",
      historyEntries: [],
      userPrompt: "請回覆測試 OK",
    });

    assert.equal(
      capturedUrl,
      "https://mock-openai.example.test/v1/chat/completions",
    );
    assert.equal(capturedAuth, "Bearer sk-test-sdk-key-1234");
    assert.match(result.replyText, /官方 OpenAI SDK/);
    assert.equal(result.usage?.totalTokens, 33);
  });
});
