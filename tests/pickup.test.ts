import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bot } from 'grammy';
import { install } from '../src/pickup.js';
import { extract, dateMs } from '../src/extract.js';
import { createOpenAIClient } from '../src/openai.js';

const answer = {
  valid: true,
  target: 0,
  title: '上傳簡報',
  notes: '組長交 PDF',
  date1: '2026/12/18 18:00',
  date2: '2026/12/21 18:00',
  source1: '原公告',
  source2: '助教',
};

function setup(t: import('node:test').TestContext, demo = 60) {
  const dir = mkdtempSync(join(tmpdir(), 'pickup-'));
  let db: DatabaseSync,
    bot: Bot,
    tick: () => Promise<void>,
    seq = 0,
    time = dateMs('2026/12/12 10:00');
  const out: string[] = [];
  const a = { ...answer };
  const ai = createOpenAIClient({
    apiKey: 'fake',
    fetch: (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(a) } }] }), {
        headers: { 'content-type': 'application/json' },
      })) as unknown as Parameters<typeof createOpenAIClient>[0]['fetch'],
  });
  function boot() {
    db?.close();
    db = new DatabaseSync(join(dir, 'test.db'));
    bot = new Bot('1:test', {
      botInfo: { id: 1, is_bot: true, username: 'test', first_name: 'test' } as never,
    });
    bot.api.config.use(async (_, method, payload) => {
      if (method === 'sendMessage') out.push((payload as { text: string }).text);
      return { ok: true, result: true } as never;
    });
    tick = install(
      bot,
      db,
      '22',
      (p, candidates) => extract(ai, 'test', p, candidates),
      demo,
      () => time,
    );
  }
  boot();
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function push(value: string, callback = false, id = 22) {
    const from = { id, first_name: 'A', is_bot: false };
    const message = {
      message_id: ++seq,
      date: time / 1000,
      chat: { type: 'private', id },
      from,
      text: value,
    };
    await bot.handleUpdate({
      update_id: seq,
      ...(callback
        ? { callback_query: { id: String(seq), from, message, data: value, chat_instance: 'x' } }
        : { message }),
    } as never);
  }
  return {
    out,
    boot,
    a,
    push,
    click: (s: string) => push(s, true),
    pair: async () => {
      await push('簡報12/18 18:00，助教改12/21 18:00');
    },
    advance: async (ms: number) => {
      time += ms;
      await tick();
    },
    state: () => db.prepare('SELECT state FROM tasks ORDER BY id DESC').get()?.state,
  };
}

test('四步流程、重複確認、重啟恢復、單次提醒及結案', async (t) => {
  const s = setup(t);
  await s.pair();
  assert.match(s.out[0]!, /尚未排提醒/);
  assert.match(s.out[0]!, /12\/18.*\n.*12\/21/);
  await s.advance(90000);
  assert.equal(s.state(), 'draft');
  await s.click('1:1');
  assert.match(s.out.at(-1)!, /截止 2026\/12\/21/);
  await s.click('0:1');
  s.boot();
  await s.advance(59999);
  assert.equal(s.state(), 'active');
  await s.advance(1);
  assert.equal(s.state(), 'sent');
  await s.click('done:1');
  assert.equal(s.state(), 'done');
  s.boot();
  await s.advance(86400000);
  assert.equal(s.out.filter((x) => x.startsWith('提醒你')).length, 1);
});

test('提前完成後零通知', async (t) => {
  const s = setup(t);
  await s.pair();
  await s.click('0:1');
  await s.click('done:1');
  const n = s.out.length;
  s.boot();
  await s.advance(61000);
  assert.equal(s.out.length, n);
});

test('非授權使用者、取消、失效按鈕', async (t) => {
  const s = setup(t);
  await s.push('秘密', false, 55);
  assert.equal(s.out.length, 0);
  await s.pair();
  await s.click('cancel:1');
  await s.click('0:1');
  assert.equal(s.state(), 'cancelled');
});

test('模型判定不相關、無效日期、相同及過期期限均拒絕', async (t) => {
  const s = setup(t);
  s.a.valid = false;
  await s.pair();
  s.a.valid = true;
  for (const date of ['2026/02/30 12:00', answer.date2, '2025/01/01 12:00', '明天']) {
    s.a.date1 = date;
    await s.pair();
  }
  assert.equal(s.state(), undefined);
  assert.equal(s.out.filter((x) => x.includes('無法確認')).length, 5);
});

test('正式模式原期限前一小時提醒，跨重啟保留草稿', async (t) => {
  const s = setup(t, 0);
  await s.pair();
  s.boot();
  await s.click('0:1');
  assert.match(s.out.at(-1)!, /12\/18 17:00/);
  await s.advance(7 * 86400000);
  assert.equal(s.state(), 'sent');
});

import { pairIfNeeded } from '../src/pair.js';

test('Bot ID 填錯時須私訊配對，綁定後可用 /start 並跨重啟保存', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const bot = new Bot('1:test', {
    botInfo: { id: 1, is_bot: true, username: 'test', first_name: 'test' } as never,
  });
  const out: string[] = [];
  bot.api.config.use(async (_, method, payload) => {
    if (method === 'sendMessage') out.push((payload as { text: string }).text);
    return { ok: true, result: true } as never;
  });
  let code = '';
  pairIfNeeded(
    bot,
    db,
    '1',
    '1',
    (id, router) => install(bot, db, id, async () => null, 0, Date.now, router),
    (msg) => (code = msg.split('\n')[1]!),
  );
  let n = 0;
  const push = (text: string, id = 22, type = 'private') =>
    bot.handleUpdate({
      update_id: ++n,
      message: {
        message_id: n,
        date: 100,
        chat: { type, id },
        from: { id, is_bot: false, first_name: 'A' },
        text,
      },
    } as never);
  bot.use = () => {
    throw Error('禁止啟動後註冊');
  };
  await push('/pair wrong');
  await push(code, 55, 'group');
  assert.equal(out.length, 0);
  await push(code);
  await push('/start');
  assert.match(out[1]!, /直接傳/);
  await push(code, 55);
  await push('/start', 55);
  assert.equal(out.length, 2);
  let owner = '';
  pairIfNeeded(bot, db, '1', '1', (id) => (owner = id));
  assert.equal(owner, '22');
});

test('單則建立，改期確認前保留原期限，重啟後只送新版', async (t) => {
  const s = setup(t, 0);
  s.a.date2 = '';
  await s.push('簡報12/18 18:00');
  assert.match(s.out[0]!, /確認建立提醒/);
  await s.click('0:1');
  s.boot();
  s.a.target = 1;
  s.a.date1 = answer.date2;
  await s.push('簡報改到12/21 18:00');
  assert.match(s.out.at(-1)!, /原截止 2026\/12\/18/);
  await s.click('0:2');
  await s.click('done:1');
  s.boot();
  await s.advance(7 * 86400000);
  assert.equal(s.out.filter((x) => x.startsWith('提醒你')).length, 0);
  await s.advance(3 * 86400000);
  assert.equal(s.out.filter((x) => x.startsWith('提醒你')).length, 1);
  assert.match(s.out.at(-1)!, /12\/21/);
});

test('兩則未確認公告合併，舊草稿失效', async (t) => {
  const s = setup(t);
  s.a.date2 = '';
  await s.push('簡報12/18 18:00');
  s.boot();
  s.a.target = 1;
  s.a.date1 = answer.date2;
  await s.push('改到12/21 18:00');
  assert.match(s.out.at(-1)!, /12\/18.*\n.*12\/21/);
  await s.click('0:1');
  assert.equal(s.state(), 'draft');
  await s.click('1:2');
  assert.equal(s.state(), 'active');
});

test('指定改期後保留原期限，原提醒仍送達', async (t) => {
  const s = setup(t);
  s.a.date2 = '';
  await s.push('簡報12/18 18:00');
  await s.click('0:1');
  s.a.date1 = answer.date2;
  await s.push('/move 1 12/21 18:00');
  await s.click('cancel:2');
  await s.advance(61000);
  assert.match(s.out.at(-1)!, /12\/18/);
});

test('同期限不重排，無法辨識對象時請使用者指定', async (t) => {
  const s = setup(t);
  s.a.date2 = '';
  await s.push('簡報12/18 18:00');
  await s.click('0:1');
  s.a.target = 1;
  await s.push('簡報12/18 18:00');
  assert.match(s.out.at(-1)!, /保留原提醒/);
  s.a.target = -1;
  await s.push('改到明天18:00');
  assert.match(s.out.at(-1)!, /move/);
});

test('關聯選擇、改回舊期限警告與復原完成均需再次確認', async (t) => {
  const s = setup(t, 0);
  s.a.date2 = '';
  await s.push('簡報截止12/18 18:00');
  await s.click('0:1');
  s.a.target = -1;
  s.a.date1 = '2026/12/21 18:00';
  await s.push('改到12/21 18:00');
  assert.match(s.out.at(-1)!, /指哪一項/);
  await s.click('link:2:1');
  assert.match(s.out.at(-1)!, /原提醒/);
  await s.click('0:3');
  await s.click('undo:3');
  assert.match(s.out.at(-1)!, /12\/18/);
  await s.click('cancel:4');
  s.a.target = 3;
  s.a.date1 = '2026/12/18 18:00';
  await s.push('簡報截止12/18 18:00');
  assert.match(s.out.at(-1)!, /舊公告/);
  await s.click('cancel:5');
  await s.click('done:3');
  await s.click('undo:3');
  assert.equal(s.state(), 'draft');
  await s.click('0:6');
  assert.equal(s.state(), 'active');
});

test('每日摘要預設關閉，同一天重啟不重發，支援排程查詢', async (t) => {
  const s = setup(t, 0);
  await s.advance(10000);
  assert.equal(s.out.length, 0);
  await s.push('/daily 10:01');
  await s.advance(60000);
  s.boot();
  await s.advance(30000);
  assert.equal(s.out.filter((x) => x.includes('今日及逾期待辦')).length, 1);
  await s.push('/status');
  assert.match(s.out.at(-1)!, /排程 正常/);
  await s.push('/daily off');
  await s.advance(86400000);
  assert.equal(s.out.filter((x) => x.includes('今日及逾期待辦')).length, 1);
});
