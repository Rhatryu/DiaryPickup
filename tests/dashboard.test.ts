import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { localTask } from '../src/ai/extract.js';
import { once } from 'node:events';
import { Bot } from 'grammy';
import { createDashboard, dashboard } from '../src/web/dashboard.js';
import { install } from '../src/bot/pickup.js';
import { createOpenAIClient } from '../src/ai/openai.js';

test('個人空間拒絕無憑證存取，網頁新增、確認、完成與 Telegram 共享紀錄', async (t) => {
  const db = new DatabaseSync(':memory:');
  const bot = new Bot('1:mock');
  const output: string[] = [];
  bot.api.config.use(async (_, method, payload) => {
    if (method === 'sendMessage') output.push((payload as { text: string }).text);
    return { ok: true, result: true } as never;
  });
  const app = install(
    bot,
    db,
    '22',
    async () => [
      {
        title: '繳交報告',
        notes: '一份',
        category: '課業',
        sources: ['網頁'],
        dates: [],
        partialDate: '2099/01/05',
        missing: 'time',
      },
    ],
    0,
    Date.now,
    bot,
    {
      client: createOpenAIClient({ apiKey: 'fake' }),
      botToken: '1:mock',
      apiRoot: 'http://127.0.0.1',
    },
  );
  let resolve!: (u: URL) => void;
  const promise = new Promise<URL>((r) => (resolve = r));
  const log = t.mock.method(console, 'log', (msg: string) =>
    resolve(new URL(msg.slice(msg.indexOf('http')))),
  );
  let requests = 0;
  const close = dashboard(db, '22', '1', app, async () => {
    requests++;
    return { summary: '測試摘要', focus: [] };
  });
  t.after(() => {
    close();
    db.close();
  });
  const url = await promise;
  log.mock.restore();
  assert.equal((await fetch(url.origin + '/api')).status, 403);
  assert.equal(
    (
      await fetch(url.origin + '/transcribe', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + url.hash.slice(1) },
      })
    ).status,
    404,
  );
  const html = await (await fetch(url.origin)).text();
  assert.match(html, /今天的重點/);
  const assets = Array.from(
    html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g),
    (match) => match[1]!,
  );
  assert.ok(assets.length > 0);
  for (const asset of assets) {
    const response = await fetch(new URL(asset, url.origin));
    assert.equal(response.status, 200, asset);
    assert.match(
      response.headers.get('content-type') ?? '',
      asset.endsWith('.js') ? /javascript/ : /css/,
    );
    assert.ok((await response.text()).trim().length > 0);
  }
  assert.equal((await fetch(url.origin + '/src/main.ts')).status, 403);
  async function call(body?: object) {
    const r = await fetch(url.origin + '/api', {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + url.hash.slice(1) },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(r.status, 200);
    return (await r.json()) as { items: Array<{ state: string; alarm: string }> };
  }
  await call({ text: '2099/01/05 交報告' });
  assert.equal((await call()).items[0]?.state, 'draft');
  const headers = { authorization: 'Bearer ' + url.hash.slice(1) };
  const endpoint = url.origin + '/brief';
  assert.equal(
    ((await (await fetch(endpoint, { headers })).json()) as { mode: string }).mode,
    'local',
  );
  assert.equal(requests, 0);
  assert.equal((await fetch(endpoint, { headers, method: 'POST' })).status, 200);
  assert.equal(requests, 1);
  await call({ action: '0:1' });
  assert.equal((await call()).items[0]?.alarm, '2099/01/05 09:00');
  await call({ action: 'done:1' });
  assert.equal((await call()).items[0]?.state, 'done');
  assert.match(output.at(-1)!, /已標記完成/);
});

test('網頁批次確認、修改與取消共用 Telegram 排程，失效選項整批回滾', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const bot = new Bot('1:mock');
  const output: string[] = [];
  bot.api.config.use(async (_, method, payload) => {
    if (method === 'sendMessage') output.push((payload as { text: string }).text);
    return { ok: true, result: true } as never;
  });
  let calls = 0;
  const app = install(
    bot,
    db,
    '22',
    async () => {
      calls++;
      return [
        {
          title: '交作業',
          notes: '無',
          sources: ['原公告', '助教'],
          dates: [Date.parse('2099-01-02T11:00+08:00'), Date.parse('2099-01-03T15:00+08:00')],
        },
        {
          title: '開會',
          notes: '無',
          sources: ['網頁'],
          dates: [],
          missing: 'date',
          partialTime: '13:00',
        },
      ];
    },
    0,
    Date.now,
    bot,
    {
      client: createOpenAIClient({ apiKey: 'fake' }),
      botToken: '1:mock',
      apiRoot: 'http://127.0.0.1',
    },
  );
  let resolve!: (url: URL) => void;
  const urlPromise = new Promise<URL>((r) => (resolve = r));
  const log = t.mock.method(console, 'log', (msg: string) =>
    resolve(new URL(msg.slice(msg.indexOf('http')))),
  );
  let uploads = 0;
  const voice = createOpenAIClient({
    apiKey: 'test',
    fetch: (async (url: string) => {
      assert.match(url, /audio\/transcriptions$/);
      uploads++;
      return new Response(JSON.stringify({ text: '明天下午三點開會' }), {
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as Parameters<typeof createOpenAIClient>[0]['fetch'],
  });
  const close = dashboard(db, '22', '1', app, undefined, voice);
  t.after(close);
  const url = await urlPromise;
  log.mock.restore();
  async function call(body?: object, status = 200) {
    const res = await fetch(url.origin + '/api', {
      headers: { authorization: 'Bearer ' + url.hash.slice(1) },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(res.status, status);
    return (await res.json()) as {
      ids: number[];
      id: number;
      items: Array<{
        id: number;
        state: string;
        alarm: string;
        optionSources: string[];
        before: string;
        previousSource: string;
      }>;
    };
  }
  const voiceUrl = url.origin + '/transcribe';
  const headers = {
    authorization: 'Bearer ' + url.hash.slice(1),
    'Content-Type': 'audio/webm',
    'X-Audio-Seconds': '3',
  };
  assert.equal((await fetch(voiceUrl, { method: 'POST' })).status, 403);
  assert.equal((await fetch(voiceUrl, { method: 'POST', headers })).status, 400);
  assert.equal(
    (
      await fetch(voiceUrl, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'text/plain' },
        body: 'hello',
      })
    ).status,
    400,
  );
  assert.equal(uploads, 0);
  const transcript = await fetch(voiceUrl, {
    method: 'POST',
    headers,
    body: Buffer.from('mock audio'),
  });
  assert.deepEqual(await transcript.json(), { text: '明天下午三點開會' });
  assert.equal(uploads, 1);
  assert.equal(calls, 0);
  assert.equal(output.length, 0);
  assert.deepEqual((await call({ text: '兩項任務' })).ids, [1, 2]);
  assert.deepEqual((await call()).items[0]?.optionSources, ['原公告', '助教']);
  await call(
    {
      batch: [
        { id: 1, choice: 1 },
        { id: 2, choice: 0 },
      ],
    },
    409,
  );
  assert.deepEqual(
    (await call()).items.map((x) => x.state),
    ['draft', 'draft'],
  );
  await call({ edit: { id: 2, date: '2099-02-30', time: '13:00' } }, 409);
  await call({ edit: { id: 2, date: '2001-01-01', time: '' } }, 409);
  assert.equal((await call({ edit: { id: 2, date: '2099-01-04', time: '13:00' } })).id, 3);
  await call({
    batch: [
      { id: 1, choice: 1 },
      { id: 3, choice: 0 },
    ],
  });
  assert.deepEqual(
    (await call()).items.map((x) => x.alarm),
    ['2099/01/03 14:00', '2099/01/04 12:00'],
  );
  const change = { id: 1, date: '2099-01-06', time: '' };
  assert.equal((await call({ edit: change })).id, 4);
  const before = (await call()).items;
  assert.equal(before[0]?.before, '2099/01/03 15:00');
  assert.equal(before[0]?.previousSource, '助教');
  assert.equal(before.find((x) => x.id === 1)?.state, 'active');
  await call({ batch: [{ id: 4, choice: 'cancel' }] });
  assert.equal((await call()).items[0]?.state, 'active');
  await call({ edit: change });
  await call(
    {
      batch: [
        { id: 5, choice: 0 },
        { id: 2, choice: 0 },
      ],
    },
    409,
  );
  assert.equal((await call()).items.find((x) => x.id === 1)?.state, 'active');
  await call({ batch: [{ id: 5, choice: 0 }] });
  assert.deepEqual(
    (await call()).items.map((x) => x.alarm),
    ['2099/01/04 12:00', '2099/01/06 09:00'],
  );
  assert.equal(calls, 1);
  assert.match(output.at(-1)!, /已更新提醒/);
  await call({ batch: [{ id: 5, choice: 0 }] }, 409);
});

test('網頁手動改期沿用提前一天，ICS 只包含生效版本，復原預覽可取消', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const bot = new Bot('1:mock');
  bot.api.config.use(async () => ({ ok: true, result: true }) as never);
  let count = 0;
  const app = install(bot, db, '22', async () => {
    count++;
    return [
      {
        title: '期末影片',
        notes: '無',
        sources: ['公告'],
        dates: [Date.parse('2099-01-05T18:00:00+08:00')],
        leadMinutes: 1440,
      },
    ];
  });
  await app.submit('期末影片', Date.now(), '網頁');
  await app.action('0:1');
  const draft = await app.editDate({ id: 1, date: '2099-01-08', time: '18:00' });
  assert.match(app.extra.calendar(), /DTSTART:20990105T100000Z/);
  await app.batch([{ id: draft.id, choice: 0 }]);
  const active = app.extra.active()[0]!;
  assert.equal(active.due - active.alarm, 86400000);
  assert.match(app.extra.calendar(), /DTSTART:20990108T100000Z/);
  assert.doesNotMatch(app.extra.calendar(), /20990105/);
  const undo = app.extra.undo(active.id);
  await app.batch([{ id: undo.id, choice: 'cancel' }]);
  assert.equal(app.extra.active()[0]?.id, active.id);
  await app.action('done:' + active.id);
  const restore = app.extra.undo(active.id);
  await app.batch([{ id: restore.id, choice: 'cancel' }]);
  assert.equal(app.extra.active().length, 0);
  assert.equal(count, 1);
});

test('/web 個人連結隔離兩個帳號，換發及逾時後拒絕舊連結', async (t) => {
  const db = new DatabaseSync(':memory:');
  const web = createDashboard(db, '1');
  t.after(() => {
    web.close();
    db.close();
  });
  await new Promise((resolve) => setImmediate(resolve));
  const bot = new Bot('1:mock', {
    botInfo: { id: 1, username: 'test', is_bot: true, first_name: 'test' } as never,
  });
  const messages: string[] = [];
  bot.api.config.use(async (_, method, payload) => {
    if (method === 'sendMessage') messages.push((payload as { text: string }).text);
    return { ok: true, result: true } as never;
  });
  const options = {
    client: createOpenAIClient({ apiKey: 'fake' }),
    botToken: '1:mock',
    apiRoot: 'http://127.0.0.1',
  };
  let issue: () => string | undefined;
  const app = install(bot, db, '22', async () => null, 0, Date.now, bot, {
    ...options,
    webLink: () => issue(),
  });
  issue = web.add('22', app);
  const second = new Bot('1:mock');
  const other = web.add(
    '33',
    install(second, db, '33', async () => null, 0, Date.now, second, options),
  );
  await bot.handleUpdate({
    update_id: 1,
    message: {
      message_id: 1,
      chat: { id: 22, type: 'private' },
      from: { id: 22, is_bot: false },
      text: '/web',
    },
  } as never);
  const first = new URL(messages[0]!.split('\n').at(-1)!);
  const next = new URL(other()!);
  function api(url: URL, body?: object) {
    return fetch(url.origin + '/api', {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + url.hash.slice(1) },
      body: JSON.stringify(body),
    });
  }
  assert.equal((await api(first, { daily: '08:00' })).status, 200);
  assert.equal((await api(next, { daily: '09:00' })).status, 200);
  assert.equal(db.prepare("SELECT clock FROM daily WHERE chat='22'").get()?.clock, '08:00');
  assert.equal(db.prepare("SELECT clock FROM daily WHERE chat='33'").get()?.clock, '09:00');
  issue();
  assert.equal((await api(first)).status, 403);
  assert.equal((await api(next)).status, 200);
  const later = Date.now() + 3600001;
  t.mock.method(Date, 'now', () => later);
  assert.equal((await api(next)).status, 403);
});

test('/web 公開模式提供個人 HTTPS 按鈕', async (t) => {
  const db = new DatabaseSync(':memory:');
  const web = createDashboard(db, '1', undefined, undefined, 'https://pickup.example.com');
  t.after(() => {
    web.close();
    db.close();
  });
  await new Promise((resolve) => setImmediate(resolve));
  const bot = new Bot('1:mock', {
    botInfo: { id: 1, username: 'test', is_bot: true, first_name: 'test' } as never,
  });
  const messages: unknown[] = [];
  bot.api.config.use(async (_, method, payload) => {
    if (method === 'sendMessage') messages.push(payload);
    return { ok: true, result: true } as never;
  });
  let link: () => string | undefined;
  const app = install(bot, db, '22', async () => null, 0, Date.now, bot, {
    client: createOpenAIClient({ apiKey: 'fake' }),
    botToken: '1:mock',
    apiRoot: 'http://127.0.0.1',
    webLink: () => link(),
  });
  link = web.add('22', app);
  await bot.handleUpdate({
    update_id: 1,
    message: {
      message_id: 1,
      chat: { id: 22, type: 'private' },
      from: { id: 22, is_bot: false },
      text: '/web',
    },
  } as never);
  const msg = messages[0] as {
    protect_content: boolean;
    reply_markup: { inline_keyboard: { url: string }[][] };
  };
  assert.equal(msg.protect_content, true);
  const url = new URL(msg.reply_markup.inline_keyboard[0]![0]!.url);
  assert.equal(url.origin, 'https://pickup.example.com');
  assert.match(url.hash, /^#[a-f0-9]{48}$/);
});

test('獨立網頁登入、免費解析、到期提醒、完成與登出，不需要 Telegram 或 AI', async (t) => {
  const db = new DatabaseSync(':memory:');
  const accessKey = 'x'.repeat(48);
  const web = createDashboard(db, 'web', undefined, undefined, undefined, 0, {
    accessKey,
    ai: false,
  });
  let now = Date.now();
  const app = install(undefined, db, 'web', localTask, 1, () => now);
  web.add('web', app, true);
  t.after(() => {
    web.close();
    db.close();
  });
  await once(web.server, 'listening');
  const addr = web.server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = 'http://127.0.0.1:' + addr.port;
  const request = (path: string, key: string, body?: object) =>
    fetch(origin + path, {
      headers: { authorization: 'Bearer ' + key },
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    });
  assert.equal((await request('/login', 'wrong', {})).status, 403);
  assert.equal((await request('/api', accessKey)).status, 403);
  const { token } = (await (await request('/login', accessKey, {})).json()) as { token: string };
  async function call(body?: object) {
    const response = await request('/api', token, body);
    assert.equal(response.status, 200);
    return (await response.json()) as {
      telegram: boolean;
      items: { title: string; state: string; sentAt: number }[];
    };
  }
  assert.equal((await call()).telegram, false);
  await call({ text: '明天 18:00 交報告' });
  const draft = (await call()).items[0]!;
  assert.equal(draft.title, '交報告');
  assert.equal(draft.state, 'draft');
  await call({ action: '0:1' });
  assert.equal((await call()).items[0]?.state, 'active');
  now += 3000;
  await app();
  assert.equal((await call()).items[0]?.sentAt, now);
  await call({ action: 'done:1' });
  assert.equal((await call()).items[0]?.state, 'done');
  await request('/logout', token, {});
  assert.equal((await request('/api', token)).status, 403);
});

test('本機解析保留待補期限，拒絕不存在或多重日期', async () => {
  const parse = (text: string) => localTask([{ text, at: Date.now() }]);
  assert.equal((await parse('交報告'))?.missing, 'datetime');
  assert.equal((await parse('明天交報告'))?.missing, 'time');
  assert.equal((await parse('交報告 18:00'))?.partialTime, '18:00');
  assert.equal(await parse('明天或後天交報告'), null);
  await assert.rejects(parse('2099/02/30 交報告'));
});

test('網頁加開 Telegram 推播後只傳一次到期提醒', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let now = Date.now();
  const output: string[] = [];
  const app = install(undefined, db, 'web', localTask, 1, () => now, undefined, undefined, {
    notify: async (text) => output.push(text),
  });
  await app.submit('明天 18:00 交報告', now, '網頁');
  await app.action('0:1');
  assert.equal(output.length, 0);
  now += 3000;
  await app();
  await app();
  assert.equal(output.length, 1);
  assert.match(output[0]!, /交報告/);
});
