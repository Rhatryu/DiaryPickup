import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  appendHistory,
  formatHistoryEntries,
  getNextUpdateOffset,
  readHistory,
  type ChatHistoryEntry,
} from '../src/storage/history.js';

describe('history module', () => {
  let tmpDir: string;

  before(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tg-openai-history-'));
  });

  after(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('returns an empty array when the history file does not exist', async () => {
    const filePath = path.join(tmpDir, 'missing', 'chat-history.json');
    const entries = await readHistory({ filePath });
    assert.deepEqual(entries, []);
    assert.equal(getNextUpdateOffset(entries), undefined);
  });

  it('appends, sorts chronologically, deduplicates, and filters entries', async () => {
    const filePath = path.join(tmpDir, 'nested', 'chat-history.json');

    const entriesToWrite: ChatHistoryEntry[] = [
      {
        timestamp: '2026-12-10T05:02:00.000Z',
        direction: 'incoming',
        chatId: '1001',
        messageId: 2,
        sender: '@alice',
        text: '第二則訊息',
        updateId: 501,
      },
      {
        timestamp: '2026-12-10T05:01:00.000Z',
        direction: 'outgoing',
        chatId: '1001',
        messageId: 1,
        sender: '@mybot',
        text: '第一則訊息',
      },
      {
        timestamp: '2026-12-10T05:03:00.000Z',
        direction: 'incoming',
        chatId: '2002',
        messageId: 10,
        sender: '@bob',
        text: '其他聊天室',
        updateId: 502,
      },
    ];

    await appendHistory(entriesToWrite, { filePath });

    // 重複寫入相同 (chatId, direction, messageId) 應去重不重複出現
    await appendHistory(
      {
        timestamp: '2026-12-10T05:02:00.000Z',
        direction: 'incoming',
        chatId: '1001',
        messageId: 2,
        sender: '@alice',
        text: '第二則訊息',
        updateId: 501,
      },
      { filePath },
    );

    const all = await readHistory({ filePath });
    assert.equal(all.length, 3);
    assert.deepEqual(
      all.map((e) => e.messageId),
      [1, 2, 10],
    );
    assert.equal(getNextUpdateOffset(all), 503);

    const chat1001 = await readHistory({ filePath, chatId: '1001' });
    assert.equal(chat1001.length, 2);
    assert.deepEqual(
      chat1001.map((e) => e.text),
      ['第一則訊息', '第二則訊息'],
    );

    const limited = await readHistory({ filePath, limit: 2 });
    assert.equal(limited.length, 2);
    assert.deepEqual(
      limited.map((e) => e.messageId),
      [2, 10],
    );

    const formatted = formatHistoryEntries(chat1001);
    assert.match(formatted, /\[OUT\] chat=1001 msg=#1 @mybot: 第一則訊息/);
    assert.match(formatted, /\[IN \] chat=1001 msg=#2 @alice: 第二則訊息/);
  });

  it('truncates to maxEntries while preserving the newest records', async () => {
    const filePath = path.join(tmpDir, 'truncated.json');

    const batch: ChatHistoryEntry[] = [1, 2, 3, 4, 5].map((n) => ({
      timestamp: `2026-12-10T05:0${n}:00.000Z`,
      direction: n % 2 === 0 ? 'incoming' : 'outgoing',
      chatId: '9001',
      messageId: n,
      sender: n % 2 === 0 ? '@user' : '@bot',
      text: `msg-${n}`,
    }));

    const stored = await appendHistory(batch, { filePath, maxEntries: 3 });
    assert.equal(stored.length, 3);
    assert.deepEqual(
      stored.map((e) => e.messageId),
      [3, 4, 5],
    );

    const reloaded = await readHistory({ filePath });
    assert.deepEqual(
      reloaded.map((e) => e.text),
      ['msg-3', 'msg-4', 'msg-5'],
    );
  });
});
