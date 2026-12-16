import dotenv from 'dotenv';
import { createDecipheriv, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appRoot } from './runtime.js';

declare const __PICKUP_ENV_BLOB__: string | undefined;

// Keep this value in sync with scripts/build-portable.mjs.
const EMBEDDED_ENV_KEY_SEED = 'pickup-portable-embedded-env-v1';

function readEmbeddedEnv(): Record<string, string> {
  if (typeof __PICKUP_ENV_BLOB__ !== 'string' || !__PICKUP_ENV_BLOB__) return {};
  const raw = Buffer.from(__PICKUP_ENV_BLOB__, 'base64');
  if (raw.length < 29) throw new Error('內嵌設定格式無效');
  const key = createHash('sha256').update(EMBEDDED_ENV_KEY_SEED).digest();
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString(
    'utf8',
  );
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

export const DEFAULT_TELEGRAM_API_ROOT = 'https://api.telegram.org';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';
export const DEFAULT_HISTORY_FILE_PATH = 'data/chat-history.json';

export interface TelegramConfig {
  botToken: string;
  chatId?: string;
  apiRoot: string;
  historyFilePath: string;
}

export interface OpenAIConfig {
  apiKey: string;
  model: string;
  baseURL?: string;
  historyFilePath: string;
}

export interface AppConfig {
  telegram: TelegramConfig;
  openai: OpenAIConfig;
  historyFilePath: string;
}

export class ConfigError extends Error {
  readonly missingKeys: readonly string[];
  readonly invalidKeys: readonly string[];

  constructor(message: string, options?: { missingKeys?: string[]; invalidKeys?: string[] }) {
    super(message);
    this.name = 'ConfigError';
    this.missingKeys = options?.missingKeys ?? [];
    this.invalidKeys = options?.invalidKeys ?? [];
  }
}

let dotenvLoaded = false;

/**
 * 載入設定（只會載入一次）。
 * 優先順序：作業系統環境變數 > 程式旁的 .env > 執行檔內嵌的加密設定。
 */

export function loadDotenvOnce(): void {
  if (dotenvLoaded) return;
  dotenvLoaded = true;
  const fromSystem = new Set(Object.keys(process.env));
  for (const [key, value] of Object.entries(readEmbeddedEnv())) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  try {
    const local = dotenv.parse(readFileSync(join(appRoot(), '.env'), 'utf8'));
    for (const [key, value] of Object.entries(local)) {
      if (!fromSystem.has(key)) process.env[key] = value;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/**
 * 將敏感金鑰或 Token 遮罩為可安全輸出於日誌的字串。
 */

export function maskSecret(value: string | undefined | null): string {
  if (!value) {
    return '(未設定)';
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return '(未設定)';
  }
  if (trimmed.length <= 8) {
    return '***';
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

/**
 * 將錯誤訊息中可能意外出現的敏感字串替換為 [REDACTED]。
 */

export function sanitizeSecrets(
  text: string,
  secrets: ReadonlyArray<string | undefined | null>,
): string {
  let sanitized = text;
  for (const secret of secrets) {
    if (!secret) continue;
    const trimmed = secret.trim();
    if (trimmed.length < 4) continue;
    sanitized = sanitized.split(trimmed).join('[REDACTED]');
  }
  return sanitized;
}

function getTrimmed(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const raw = env[key];
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function assertValidHttpUrl(key: string, value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`環境變數 ${key} 不是有效的 URL（需以 http:// 或 https:// 開頭）。`, {
      invalidKeys: [key],
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigError(`環境變數 ${key} 必須使用 http:// 或 https:// 協定。`, {
      invalidKeys: [key],
    });
  }
  return value.replace(/\/+$/, '');
}

function validateBotTokenFormat(token: string): boolean {
  // 標準 Telegram Bot Token 格式為 <數字>:<英數底線連字號>，且不可含空白
  return /^\d+:[A-Za-z0-9_-]+$/.test(token);
}

export function getHistoryFilePath(env?: NodeJS.ProcessEnv): string {
  const source = env ?? (loadDotenvOnce(), process.env);
  return getTrimmed(source, 'HISTORY_FILE_PATH') ?? DEFAULT_HISTORY_FILE_PATH;
}

export function loadTelegramConfig(env?: NodeJS.ProcessEnv): TelegramConfig {
  const source = env ?? (loadDotenvOnce(), process.env);
  const missingKeys: string[] = [];
  const invalidKeys: string[] = [];
  const messages: string[] = [];

  const botToken = getTrimmed(source, 'TELEGRAM_BOT_TOKEN');
  if (!botToken) {
    missingKeys.push('TELEGRAM_BOT_TOKEN');
  } else if (!validateBotTokenFormat(botToken)) {
    invalidKeys.push('TELEGRAM_BOT_TOKEN');
    messages.push('TELEGRAM_BOT_TOKEN 格式不正確（應為 <bot_id>:<secret>，已隱藏實際值）。');
  }

  const chatId = getTrimmed(source, 'TELEGRAM_CHAT_ID');
  if (missingKeys.length > 0) {
    messages.unshift(
      `缺少必要的 Telegram 環境變數：${missingKeys.join(', ')}。請參考 .env.example 設定 .env。`,
    );
  }

  if (missingKeys.length > 0 || invalidKeys.length > 0) {
    throw new ConfigError(messages.join(' '), { missingKeys, invalidKeys });
  }

  const rawApiRoot = getTrimmed(source, 'TELEGRAM_API_ROOT') ?? DEFAULT_TELEGRAM_API_ROOT;
  const apiRoot = assertValidHttpUrl('TELEGRAM_API_ROOT', rawApiRoot);
  const historyFilePath = getHistoryFilePath(source);

  return {
    botToken: botToken!,
    chatId,
    apiRoot,
    historyFilePath,
  };
}

export function loadOpenAIConfig(env?: NodeJS.ProcessEnv): OpenAIConfig {
  const source = env ?? (loadDotenvOnce(), process.env);
  const apiKey = getTrimmed(source, 'OPENAI_API_KEY');

  if (!apiKey) {
    throw new ConfigError(
      '缺少必要的 OpenAI 環境變數：OPENAI_API_KEY。請參考 .env.example 設定 .env。',
      { missingKeys: ['OPENAI_API_KEY'] },
    );
  }

  if (/\s/.test(apiKey)) {
    throw new ConfigError('OPENAI_API_KEY 格式不正確（不可包含空白字元，已隱藏實際值）。', {
      invalidKeys: ['OPENAI_API_KEY'],
    });
  }

  const model = getTrimmed(source, 'OPENAI_MODEL') ?? DEFAULT_OPENAI_MODEL;
  const rawBaseUrl = getTrimmed(source, 'OPENAI_BASE_URL');
  const baseURL = rawBaseUrl ? assertValidHttpUrl('OPENAI_BASE_URL', rawBaseUrl) : undefined;
  const historyFilePath = getHistoryFilePath(source);

  return {
    apiKey,
    model,
    baseURL,
    historyFilePath,
  };
}

export function loadAppConfig(env?: NodeJS.ProcessEnv): AppConfig {
  const source = env ?? (loadDotenvOnce(), process.env);
  const missingKeys: string[] = [];
  const invalidKeys: string[] = [];
  const errors: string[] = [];

  let telegram: TelegramConfig | undefined;
  let openai: OpenAIConfig | undefined;

  try {
    telegram = loadTelegramConfig(source);
  } catch (err) {
    if (err instanceof ConfigError) {
      missingKeys.push(...err.missingKeys);
      invalidKeys.push(...err.invalidKeys);
      errors.push(err.message);
    } else {
      throw err;
    }
  }

  try {
    openai = loadOpenAIConfig(source);
  } catch (err) {
    if (err instanceof ConfigError) {
      missingKeys.push(...err.missingKeys);
      invalidKeys.push(...err.invalidKeys);
      errors.push(err.message);
    } else {
      throw err;
    }
  }

  if (errors.length > 0 || !telegram || !openai) {
    throw new ConfigError(errors.join(' '), { missingKeys, invalidKeys });
  }

  return {
    telegram,
    openai,
    historyFilePath: telegram.historyFilePath,
  };
}
