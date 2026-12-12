import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ConfigError,
  DEFAULT_HISTORY_FILE_PATH,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_TELEGRAM_API_ROOT,
  loadAppConfig,
  loadOpenAIConfig,
  loadTelegramConfig,
  maskSecret,
  sanitizeSecrets,
} from "../src/config.js";

describe("config module", () => {
  it("loads valid Telegram and OpenAI config with defaults", () => {
    const config = loadAppConfig({
      TELEGRAM_BOT_TOKEN: "123456789:AAFakeTokenValue_12345",
      TELEGRAM_CHAT_ID: "987654321",
      OPENAI_API_KEY: "sk-proj-fake-key-value-9999",
    });

    assert.equal(config.telegram.botToken, "123456789:AAFakeTokenValue_12345");
    assert.equal(config.telegram.chatId, "987654321");
    assert.equal(config.telegram.apiRoot, DEFAULT_TELEGRAM_API_ROOT);
    assert.equal(config.openai.apiKey, "sk-proj-fake-key-value-9999");
    assert.equal(config.openai.model, DEFAULT_OPENAI_MODEL);
    assert.equal(config.openai.baseURL, undefined);
    assert.equal(config.historyFilePath, DEFAULT_HISTORY_FILE_PATH);
  });

  it("normalizes trailing slashes for custom TELEGRAM_API_ROOT and OPENAI_BASE_URL", () => {
    const config = loadAppConfig({
      TELEGRAM_BOT_TOKEN: "123456789:AAFakeTokenValue_12345",
      TELEGRAM_CHAT_ID: "-1001234567890",
      TELEGRAM_API_ROOT: "https://tg-proxy.example.com///",
      OPENAI_API_KEY: "sk-fake-key-123456",
      OPENAI_MODEL: "gpt-4.1-mini",
      OPENAI_BASE_URL: "https://openai-proxy.example.com/v1/",
      HISTORY_FILE_PATH: "data/custom.json",
    });

    assert.equal(config.telegram.apiRoot, "https://tg-proxy.example.com");
    assert.equal(config.openai.model, "gpt-4.1-mini");
    assert.equal(config.openai.baseURL, "https://openai-proxy.example.com/v1");
    assert.equal(config.historyFilePath, "data/custom.json");
  });

  it("throws ConfigError listing missing keys when required env vars are absent", () => {
    assert.throws(
      () => loadTelegramConfig({}),
      (err: unknown) => {
        assert(err instanceof ConfigError);
        assert.deepEqual(err.missingKeys, [
          "TELEGRAM_BOT_TOKEN",
          "TELEGRAM_CHAT_ID",
        ]);
        assert.match(err.message, /TELEGRAM_BOT_TOKEN/);
        assert.match(err.message, /TELEGRAM_CHAT_ID/);
        return true;
      },
    );

    assert.throws(
      () => loadOpenAIConfig({}),
      (err: unknown) => {
        assert(err instanceof ConfigError);
        assert.deepEqual(err.missingKeys, ["OPENAI_API_KEY"]);
        assert.match(err.message, /OPENAI_API_KEY/);
        return true;
      },
    );
  });

  it("never leaks raw secret values in validation errors", () => {
    const badToken = "NOT_A_VALID_TOKEN_SECRET_XYZ987";
    const badKey = "sk-secret with space 123456789";

    assert.throws(
      () =>
        loadTelegramConfig({
          TELEGRAM_BOT_TOKEN: badToken,
          TELEGRAM_CHAT_ID: "12345",
        }),
      (err: unknown) => {
        assert(err instanceof ConfigError);
        assert.deepEqual(err.invalidKeys, ["TELEGRAM_BOT_TOKEN"]);
        assert.equal(err.message.includes(badToken), false);
        return true;
      },
    );

    assert.throws(
      () =>
        loadOpenAIConfig({
          OPENAI_API_KEY: badKey,
        }),
      (err: unknown) => {
        assert(err instanceof ConfigError);
        assert.deepEqual(err.invalidKeys, ["OPENAI_API_KEY"]);
        assert.equal(err.message.includes(badKey), false);
        return true;
      },
    );
  });

  it("masks and sanitizes secrets safely", () => {
    assert.equal(maskSecret(undefined), "(未設定)");
    assert.equal(maskSecret(""), "(未設定)");
    assert.equal(maskSecret("short"), "***");
    assert.equal(maskSecret("sk-1234567890abcdef"), "sk-1...cdef");

    const rawErr =
      "Request failed for https://api.telegram.org/bot123456:SECRET_ABC/getMe with key sk-test-99999";
    const sanitized = sanitizeSecrets(rawErr, [
      "123456:SECRET_ABC",
      "sk-test-99999",
    ]);
    assert.equal(sanitized.includes("SECRET_ABC"), false);
    assert.equal(sanitized.includes("sk-test-99999"), false);
    assert.match(sanitized, /\[REDACTED\]/);
  });
});
