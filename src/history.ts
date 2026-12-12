import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_HISTORY_FILE_PATH } from "./config.js";

export type MessageDirection = "incoming" | "outgoing";

export interface ChatHistoryEntry {
  timestamp: string;
  direction: MessageDirection;
  chatId: string;
  messageId: number;
  sender: string;
  text: string;
  updateId?: number;
}

export interface AppendHistoryOptions {
  filePath?: string;
  maxEntries?: number;
}

export interface ReadHistoryOptions {
  filePath?: string;
  chatId?: string | number;
  direction?: MessageDirection;
  limit?: number;
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return typeof err === "object" && err !== null && "code" in err;
}

function isValidEntry(value: unknown): value is ChatHistoryEntry {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.timestamp === "string" &&
    (record.direction === "incoming" || record.direction === "outgoing") &&
    typeof record.chatId === "string" &&
    typeof record.messageId === "number" &&
    typeof record.sender === "string" &&
    typeof record.text === "string"
  );
}

function compareHistoryEntries(
  a: ChatHistoryEntry,
  b: ChatHistoryEntry,
): number {
  const timeA = Date.parse(a.timestamp);
  const timeB = Date.parse(b.timestamp);
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
    return timeA - timeB;
  }
  const isoDiff = a.timestamp.localeCompare(b.timestamp);
  if (isoDiff !== 0) {
    return isoDiff;
  }
  return a.messageId - b.messageId;
}

function entryKey(entry: ChatHistoryEntry): string {
  return `${entry.chatId}:${entry.direction}:${entry.messageId}`;
}

async function readRawHistoryFile(
  filePath: string,
): Promise<ChatHistoryEntry[]> {
  try {
    const content = await readFile(filePath, "utf8");
    const trimmed = content.trim();
    if (trimmed.length === 0) {
      return [];
    }
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw new Error(`對話紀錄檔 ${filePath} 格式無效：根節點必須是 JSON 陣列。`);
    }
    const validEntries = parsed.filter(isValidEntry);
    if (validEntries.length !== parsed.length) {
      throw new Error(`對話紀錄檔 ${filePath} 包含不完整的紀錄項目。`);
    }
    return validEntries;
  } catch (err) {
    if (isErrnoException(err) && err.code === "ENOENT") {
      return [];
    }
    throw err;
  }
}

async function writeHistoryFileAtomic(
  filePath: string,
  entries: ChatHistoryEntry[],
): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const payload = `${JSON.stringify(entries, null, 2)}\n`;
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;

  try {
    await writeFile(tempPath, payload, "utf8");
    await rename(tempPath, filePath);
  } catch (err) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * 將一筆或多筆對話紀錄附加至本地 JSON 檔案。
 * 會依 (chatId, direction, messageId) 去重、依時間排序，並可依 maxEntries 保留最新筆數。
 */
export async function appendHistory(
  input: ChatHistoryEntry | ReadonlyArray<ChatHistoryEntry>,
  options: AppendHistoryOptions = {},
): Promise<ChatHistoryEntry[]> {
  const filePath = options.filePath ?? DEFAULT_HISTORY_FILE_PATH;
  const incomingList = Array.isArray(input) ? input : [input];

  const existing = await readRawHistoryFile(filePath);
  const byKey = new Map<string, ChatHistoryEntry>();

  for (const item of existing) {
    byKey.set(entryKey(item), item);
  }
  for (const item of incomingList) {
    const normalized: ChatHistoryEntry = {
      timestamp: item.timestamp,
      direction: item.direction,
      chatId: String(item.chatId),
      messageId: item.messageId,
      sender: item.sender,
      text: item.text,
      ...(item.updateId !== undefined ? { updateId: item.updateId } : {}),
    };
    byKey.set(entryKey(normalized), normalized);
  }

  let merged = Array.from(byKey.values()).sort(compareHistoryEntries);

  if (options.maxEntries !== undefined && options.maxEntries > 0) {
    if (merged.length > options.maxEntries) {
      merged = merged.slice(merged.length - options.maxEntries);
    }
  }

  await writeHistoryFileAtomic(filePath, merged);
  return merged;
}

/**
 * 讀取本地對話紀錄，支援依 chatId、direction 過濾，以及依 limit 取最新 N 筆（回傳仍維持時間升冪順序）。
 */
export async function readHistory(
  options: ReadHistoryOptions = {},
): Promise<ChatHistoryEntry[]> {
  const filePath = options.filePath ?? DEFAULT_HISTORY_FILE_PATH;
  let entries = await readRawHistoryFile(filePath);

  if (options.chatId !== undefined) {
    const targetChatId = String(options.chatId);
    entries = entries.filter((entry) => entry.chatId === targetChatId);
  }

  if (options.direction !== undefined) {
    entries = entries.filter((entry) => entry.direction === options.direction);
  }

  entries.sort(compareHistoryEntries);

  if (options.limit !== undefined && options.limit > 0 && entries.length > options.limit) {
    entries = entries.slice(entries.length - options.limit);
  }

  return entries;
}

/**
 * 根據既有紀錄中的 updateId 計算下一次 getUpdates 可使用的 offset。
 */
export function getNextUpdateOffset(
  entries: ReadonlyArray<ChatHistoryEntry>,
): number | undefined {
  let maxUpdateId: number | undefined;
  for (const entry of entries) {
    if (typeof entry.updateId === "number") {
      if (maxUpdateId === undefined || entry.updateId > maxUpdateId) {
        maxUpdateId = entry.updateId;
      }
    }
  }
  return maxUpdateId !== undefined ? maxUpdateId + 1 : undefined;
}

/**
 * 將對話紀錄格式化為易於在終端機閱讀的多行文字。
 */
export function formatHistoryEntries(
  entries: ReadonlyArray<ChatHistoryEntry>,
): string {
  if (entries.length === 0) {
    return "（目前尚無任何本地對話紀錄）";
  }

  return entries
    .map((entry, index) => {
      const arrow = entry.direction === "incoming" ? "IN " : "OUT";
      return `${index + 1}. [${entry.timestamp}] [${arrow}] chat=${entry.chatId} msg=#${entry.messageId} ${entry.sender}: ${entry.text}`;
    })
    .join("\n");
}
