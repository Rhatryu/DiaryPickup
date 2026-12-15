import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { Bot } from 'grammy';
import { install } from '../src/bot/pickup.js';
import { localTask } from '../src/ai/extract.js';
import { accounts } from '../src/web/accounts.js';
import { createDashboard } from '../src/web/dashboard.js';
import { createOpenAIClient } from '../src/ai/openai.js';

const options = {
  master: Buffer.alloc(32, 17),
  max: 5,
  limit: 1,
  brief: true,
  voice: true,
  offline: false,
  demo: 0,
};
const password = 'test-account-42';
test('網頁註冊即登入，跨使用者讀寫、歷史與匯出隔離，登出後可重新登入', async (t) => {
  const db = new DatabaseSync(':memory:');
  const web = createDashboard(db, 'web', undefined, undefined, undefined, 0, {
    accounts: options,
    accessKey: 'legacy',
    ai: false,
  });
  t.after(() => {
    web.close();
    db.close();
  });
  await once(web.server, 'listening');
  const addr = web.server.address();
  assert.ok(addr && typeof addr !== 'string');
  async function call(path: string, token = '', body?: object, status = 200) {
    const r = await fetch('http://127.0.0.1:' + (addr as { port: number }).port + path, {
      headers: { Authorization: 'Bearer ' + token },
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    });
    assert.equal(r.status, status);
    return (await r.json()) as {
      token: string;
      items: { title: string }[];
      events: unknown[];
      ics: string;
      account: { name: string; personal: boolean };
    };
  }
  const alice = { name: 'Alice', password };
  const a = (await call('/register', '', alice)).token;
  const b = (await call('/register', '', { name: '小明同學', password })).token;
  await call('/register', '', { name: 'alice', password }, 400);
  await call('/signin', '', { ...alice, password: 'incorrect-password' }, 400);
  await call('/api', a, { text: '明天 18:00 私人作業' });
  await call('/api', a, { action: '0:1' });
  await call('/api', b, { edit: { id: 1, date: '2099-01-01', time: '15:00' } }, 409);
  await call('/api', b, { batch: [{ id: 1, choice: 'cancel' }] }, 409);
  assert.equal((await call('/api', b)).items.length, 0);
  assert.equal((await call('/api', b)).events.length, 0);
  assert.doesNotMatch((await call('/api', b, { calendar: true })).ics, /私人作業/);
  await call('/settings', a, { action: 'key', key: 'sk-12345678901234567890' });
  const response = await call('/api', a);
  assert.equal(response.account.personal, true);
  assert.doesNotMatch(JSON.stringify(response), /sk-123|test-account/);
  assert.equal((await call('/api', b)).account.personal, false);
  await call('/logout', a, {});
  await call('/api', a, undefined, 403);
  const token = (await call('/signin', '', alice)).token;
  assert.equal((await call('/api', token)).items[0]?.title, '私人作業');
  assert.equal((await call('/api', token)).account.name, 'alice');
});
test('自訂金鑰加密保存，重啟仍指定官方端點，移除後恢復站方額度與端點', async (t) => {
  const db = new DatabaseSync(':memory:');
  const client = createOpenAIClient({ apiKey: 'server', baseURL: 'https://example.invalid/v1' });
  let service = accounts(db, { ...options, client });
  t.after(() => {
    service.close();
    db.close();
  });
  const credentials = { name: 'test1', password };
  const a = await service.authenticate(true, credentials);
  assert.equal(a.voice, client);
  assert.equal(a.reserveAI(), true);
  assert.equal(a.reserveAI(), false);
  const key = 'sk-personal12345678901234';
  a.change({ action: 'key', key });
  assert.equal(a.reserveAI(), true);
  const row = db.prepare('SELECT * FROM web_accounts').get()!;
  assert.equal(Buffer.from(row.secret as Uint8Array).includes(key), false);
  assert.equal(Buffer.from(row.hash as Uint8Array).includes(password), false);
  service.close();
  service = accounts(db, { ...options, client });
  const b = await service.authenticate(false, credentials);
  assert.equal(b.voice?.apiKey, key);
  assert.equal(b.voice?.baseURL, 'https://api.openai.com/v1');
  b.change({ action: 'key', key: '' });
  assert.equal(b.voice, client);
  assert.equal(b.reserveAI(), false);
  assert.equal(db.prepare('SELECT secret FROM web_accounts').get()?.secret, null);
});
test('群組僅推播，私訊綁定後自動合併舊任務，按鈕與新增任務雙向同步', async (t) => {
  const db = new DatabaseSync(':memory:');
  const bot = new Bot('1:mock', {
    botInfo: { id: 1, username: 'pickupbot', is_bot: true, first_name: 'test' } as never,
  });
  const messages: { text: string; chat_id: number | string }[] = [];
  bot.api.config.use(async (_, method, payload) => {
    if (method === 'sendMessage') messages.push(payload as { text: string; chat_id: number });
    return {
      ok: true,
      result: method === 'getChatAdministrators' ? [{ user: { id: 22 } }] : true,
    } as never;
  });
  const service = accounts(db, {
    ...options,
    bot,
    website: () => 'https://diarypickup.noconfig.online',
  });
  t.after(() => {
    service.close();
    db.close();
  });
  const a = await service.authenticate(true, { name: 'alice', password });
  const b = await service.authenticate(true, { name: 'bobby', password });
  const link = a.change({ action: 'invite', group: true }).url!;
  const code = new URL(link).searchParams.get('startgroup');
  let mid = 0;
  const deliver = (from: number, text: string, group = true) =>
    bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: ++mid,
        date: Math.floor(Date.now() / 1000),
        chat: group
          ? { id: -123, type: 'supergroup', title: '班級' }
          : { id: from, type: 'private' },
        from: { id: from, is_bot: false, first_name: 'Alice' },
        text,
      },
    } as never);
  await deliver(33, '/start@pickupbot ' + code);
  assert.equal(a.profile().pending, undefined);
  await deliver(22, '/start@pickupbot ' + code);
  assert.equal(a.profile().pending?.title, '班級');
  assert.equal(a.profile().destination, undefined);
  const confirm = a.profile().confirm;
  assert.throws(() => b.change({ action: 'confirm', confirm }));
  a.change({ action: 'confirm', confirm });
  assert.throws(() => a.change({ action: 'confirm', confirm }));
  assert.equal(a.profile().destination?.id, '-123');
  assert.equal(b.profile().destination, undefined);
  await a.app.submit('明天 18:00 交報告', Date.now(), '網頁');
  await a.app.action('0:1');
  assert.ok(!messages.some((m) => m.text.includes('交報告')));
  db.exec('UPDATE tasks SET alarm=1');
  await a.app();
  assert.equal(messages.at(-1)?.chat_id, '-123');
  assert.match(messages.at(-1)!.text, /交報告/);
  await deliver(22, '/pickupoff@pickupbot');
  assert.equal(a.profile().destination, undefined);
  await b.app.submit('明天 18:00 其他人的作業', Date.now(), '網頁');
  const old = install(bot, db, '22', localTask);
  await old.submit('明天 18:00 舊報告', Date.now(), '私訊');
  await old.action('0:3');
  const privateLink = a.change({ action: 'invite' }).url!;
  await deliver(22, '/start ' + new URL(privateLink).searchParams.get('start'), false);
  const press = async (data: string) =>
    bot.handleUpdate({
      update_id: 99,
      callback_query: {
        id: 'test',
        from: { id: 22, is_bot: false, first_name: 'Alice' },
        message: { message_id: 2, chat: { type: 'private', id: 22 } },
        data,
      },
    } as never);
  assert.equal(a.profile().pending, undefined);
  await press('bind:' + new URL(privateLink).searchParams.get('start')!.slice(3));
  a.change({ action: 'confirm', confirm: a.profile().confirm });
  assert.equal(db.prepare('SELECT chat FROM tasks WHERE id=3').get()?.chat, a.chat);
  assert.equal(db.prepare('SELECT chat FROM task_events WHERE task=3').get()?.chat, a.chat);
  await press('lead:3:10');
  assert.equal(db.prepare('SELECT due-alarm AS diff FROM tasks WHERE id=3').get()?.diff, 600000);
  await press('done:3');
  assert.equal(db.prepare('SELECT state FROM tasks WHERE id=3').get()?.state, 'done');
  assert.equal(a.profile().destination?.id, '22');
  await deliver(22, '/list', false);
  assert.match(messages.at(-1)!.text, /交報告/);
  assert.doesNotMatch(messages.at(-1)!.text, /其他人的作業/);
  await deliver(22, '/help', false);
  assert.match(messages.at(-1)!.text, /指令說明/);
  assert.match(messages.at(-1)!.text, /\/tomorrow/);
  await deliver(22, '/web', false);
  assert.match(JSON.stringify(messages.at(-1)), /https:\/\/diarypickup\.noconfig\.online/);
  await deliver(22, '後天 18:00 新作業', false);
  assert.equal(db.prepare('SELECT chat FROM tasks WHERE id=4').get()?.chat, a.chat);
  await press('0:4');
  assert.equal(db.prepare('SELECT state FROM tasks WHERE id=4').get()?.state, 'active');
  await a.app.action('done:4');
  await deliver(22, '/list', false);
  assert.doesNotMatch(messages.at(-1)!.text, /新作業/);
  const count = messages.length;
  await deliver(22, '/list');
  await deliver(33, '/list', false);
  assert.equal(messages.length, count);
  a.change({ action: 'unlink' });
  await deliver(22, '/list', false);
  assert.match(messages.at(-1)!.text, /目前沒有未完成任務/);
  assert.equal(a.profile().destination, undefined);
});
