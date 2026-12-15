import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Bot, type InlineKeyboard } from 'grammy';
import { createOpenAIClient } from '../src/ai/openai.js';
import { installInputs } from '../src/bot/inputs.js';
import { install } from '../src/bot/pickup.js';

type Sent = { text: string; chat_id: number | string; reply_markup?: InlineKeyboard };

function setup(t: TestContext, integrated = false) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const out: Sent[] = [];
  const submissions: { text: string; at: number; source: string }[] = [];
  let seq = 0;
  let bot: Bot;
  let member = true;
  let transcriptions = 0;
  let normal = 0;
  const client = createOpenAIClient({
    apiKey: 'test',
    fetch: (async (url: string, init: RequestInit) => {
      assert.match(url, /\/audio\/transcriptions$/);
      assert.ok(init.body);
      transcriptions++;
      return new Response(JSON.stringify({ text: '明天九點校門口集合' }), {
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as Parameters<typeof createOpenAIClient>[0]['fetch'],
  });
  function boot(groupId = '-99') {
    bot = new Bot('44:dummy', {
      botInfo: { id: 44, username: 'demo', first_name: 'Test', is_bot: true } as never,
    });
    bot.api.config.use(async (_, method, payload) => {
      let result: unknown = true;
      if (method === 'sendMessage') out.push(payload as Sent);
      if (method === 'getChat') result = { type: 'supergroup', id: -99, title: '課程群' };
      if (method === 'getChatMember') result = { status: member ? 'member' : 'left' };
      if (method === 'getFile') result = { file_path: 'voice/input.oga', file_size: 30 };
      return { ok: true, result } as never;
    });
    const options = {
      botToken: '44:dummy',
      apiRoot: 'https://telegram.example.test',
      client,
      groupId,
    };
    if (integrated) {
      install(
        bot,
        db,
        '22',
        async (inputs) => {
          const { text, at, source } = inputs.at(-1)!;
          submissions.push({ text, at, source: source! });
          return { title: text, notes: '無', dates: [Date.now() + 86400000], sources: [source!] };
        },
        0,
        Date.now,
        bot,
        options,
      );
      return;
    }
    installInputs(bot, db, '22', options, async (text, at, source) => {
      submissions.push({ text, at, source });
    });
    bot.on('message:text', (ctx) => {
      if (ctx.chat.id === 22) normal++;
    });
  }
  boot();
  function send(body: object, chat = 22, user = 22, date = Math.floor(Date.now() / 1000)) {
    const from = { id: user, is_bot: false, first_name: 'Test' };
    const message = {
      message_id: ++seq,
      from,
      date,
      chat: { id: chat, type: chat < 0 ? 'supergroup' : 'private', title: '課程群' },
      ...body,
    };
    const query = { from, message, id: String(seq), chat_instance: 'test', ...body };
    return bot.handleUpdate({
      update_id: seq,
      ...('data' in body ? { callback_query: query } : { message }),
    } as never);
  }
  function button(label: string) {
    const key = out
      .at(-1)
      ?.reply_markup?.inline_keyboard.flat()
      .find((b) => b.text === label);
    assert.ok(key && 'callback_data' in key, '缺少按鈕 ' + label);
    return key.callback_data;
  }
  async function enable() {
    await send({ text: '/on' });
    await send({ data: button('已取得全員同意，啟用') });
  }
  return {
    send,
    out,
    button,
    submissions,
    enable,
    boot,
    db,
    member: (value: boolean) => {
      member = value;
    },
    transcriptions: () => transcriptions,
    normal: () => normal,
  };
}

const voice = { voice: { file_id: 'abc', duration: 8 } };

function mockVoice(t: TestContext) {
  return t.mock.method(globalThis, 'fetch', async () => new Response('OggS test voice'));
}

test('私訊語音先轉錄，修正後再次核對，跨重啟僅送一次至任務解析', async (t) => {
  const s = setup(t);
  const download = mockVoice(t);
  await s.send(voice, 22, 22, 100);
  assert.equal(download.mock.callCount(), 1);
  assert.equal(s.transcriptions(), 1);
  assert.match(s.out.at(-1)!.text, /我聽到的是/);
  const original = s.button('文字正確');
  await s.send({ data: s.button('修改文字') });
  await s.send({ text: '明天上午十點在校門口集合' });
  const corrected = s.button('文字正確');
  assert.equal(s.submissions.length, 0);
  s.boot();
  await s.send({ data: original });
  await s.send({ data: corrected }, 55, 55);
  assert.equal(s.submissions.length, 0);
  await s.send({ data: corrected });
  await s.send({ data: corrected });
  assert.deepEqual(s.submissions, [
    { text: '明天上午十點在校門口集合', at: 100000, source: '語音' },
  ]);
  assert.equal(s.normal(), 0);
});

test('語音驗證來源和大小，取消或轉錄失敗不建立草稿', async (t) => {
  const s = setup(t);
  const download = mockVoice(t);
  await s.send(voice, -99);
  await s.send(voice, 33, 33);
  await s.send({ voice: { duration: 61 } });
  await s.send({ voice: { duration: 5, file_size: 10000000 } });
  assert.equal(download.mock.callCount(), 0);
  await s.send(voice);
  const accept = s.button('文字正確');
  await s.send({ data: s.button('取消') });
  await s.send({ data: accept });
  download.mock.mockImplementation(async () => new Response(null, { status: 500 }));
  await s.send(voice);
  assert.match(s.out.at(-1)!.text, /轉錄失敗/);
  assert.equal(s.submissions.length, 0);
});

test('群組須先授權，僅私訊候選，核對後才整理。排除未授權群組、過去公告、受保護內容和閒聊', async (t) => {
  const s = setup(t);
  const notice = { text: '明天 18:00 交報告' };
  await s.send(notice, -99, 31);
  await s.send({ text: '/on' }, 55, 55);
  assert.equal(s.out.length, 0);
  await s.send({ text: '/on' });
  const grant = s.button('已取得全員同意，啟用');
  await s.send({ data: grant }, 55, 55);
  await s.send(notice, -99, 31);
  assert.equal(s.out.length, 1);
  await s.send({ data: grant });
  s.boot();
  await s.send(notice, -98, 31);
  await s.send(notice, -99, 31, 100);
  await s.send({ ...notice, has_protected_content: true }, -99, 31);
  await s.send({ text: '明天吃什麼？' }, -99, 31);
  await s.send({ text: '報告寫得不錯' }, -99, 31);
  s.member(false);
  await s.send(notice, -99, 31);
  assert.equal(s.out.length, 2);
  s.member(true);
  await s.send(notice, -99, 31);
  assert.equal(s.submissions.length, 0);
  assert.equal(s.out.length, 3);
  assert.ok(s.out.every((message) => String(message.chat_id) === '22'));
  const use = s.button('整理公告');
  await s.send({ data: use });
  await s.send({ data: use });
  assert.equal(s.submissions.length, 1);
  assert.equal(s.submissions[0]?.text, notice.text);
  assert.equal(s.submissions[0]?.source, '授權群組 · 課程群');
});

test('拒絕、重設、停止監看或切換群組後，先前授權及審核按鈕失效', async (t) => {
  const s = setup(t);
  const notice = { text: '明天 18:00 交報告' };
  await s.enable();
  await s.send(notice, -99);
  const first = s.button('整理公告');
  await s.send({ data: s.button('忽略') });
  await s.send({ data: first });
  await s.send(notice, -99);
  const second = s.button('整理公告');
  await s.send({ text: '/reset' });
  assert.equal(s.normal(), 1);
  await s.send({ data: second });
  await s.send(notice, -99);
  const third = s.button('整理公告');
  await s.send({ text: '/off' });
  await s.send({ data: third });
  const count = s.out.length;
  await s.send(notice, -99);
  assert.equal(s.out.length, count);
  await s.enable();
  s.boot('-101');
  await s.send({ text: '/group' });
  assert.match(s.out.at(-1)!.text, /關閉/);
  assert.equal(s.submissions.length, 0);
});

test('收到群組建議後離群或待審公告過期，均不可送出', async (t) => {
  const s = setup(t);
  await s.enable();
  const notice = { text: '明天 18:00 交報告' };
  await s.send(notice, -99);
  const previous = s.button('整理公告');
  s.member(false);
  await s.send({ data: previous });
  assert.match(s.out.at(-1)!.text, /未送出公告/);
  s.member(true);
  await s.send(notice, -99);
  const expired = s.button('整理公告');
  s.db.prepare('UPDATE input_reviews SET expires=0').run();
  await s.send({ data: expired });
  assert.match(s.out.at(-1)!.text, /過期/);
  assert.equal(s.submissions.length, 0);
});

test('整合私訊流程，語音與授權群組須先審閱再個別確認排程', async (t) => {
  const s = setup(t, true);
  mockVoice(t);
  await s.enable();
  await s.send({ text: '明天 18:00 交報告' }, -99, 31);
  const notice = s.button('整理公告');
  await s.send(voice);
  const recording = s.button('文字正確');
  assert.equal(s.submissions.length, 0);
  assert.deepEqual(s.db.prepare('SELECT * FROM tasks').all(), []);
  await s.send({ data: notice });
  await s.send({ data: recording });
  assert.deepEqual(
    s.submissions.map((item) => item.source),
    ['授權群組 · 課程群', '語音'],
  );
  const states = () =>
    s.db
      .prepare('SELECT state FROM tasks ORDER BY id')
      .all()
      .map((row) => row.state);
  assert.deepEqual(states(), ['draft', 'draft']);
  await s.send({ data: '0:1' });
  await s.send({ text: '/off' });
  await s.send({ text: '/reset' });
  await s.send({ data: '0:2' });
  assert.deepEqual(states(), ['active', 'cancelled']);
  assert.ok(s.out.every((message) => String(message.chat_id) === '22'));
});

test('Telegram 圖片僅提供確認、修改與取消，修改不會自動提交', async (t) => {
  const s = setup(t);
  const { default: sharp } = await import('sharp');
  const png = await sharp(
    Buffer.from(
      '<svg width="600" height="200"><rect width="600" height="200" fill="white"/><text x="80" y="120" font-size="70">TEST 2026</text></svg>',
    ),
  )
    .png()
    .toBuffer();
  t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(png)));
  await s.send({ photo: [{ file_id: 'image', width: 600, height: 200 }] });
  assert.match(s.out.at(-1)!.text, /2026/);
  assert.deepEqual(
    s.out
      .at(-1)!
      .reply_markup!.inline_keyboard.flat()
      .map((b) => b.text),
    ['確認文字並送 AI', '修改文字', '取消'],
  );
  await s.send({ data: s.button('修改文字') });
  await s.send({ text: '明天下午四點交報告' });
  assert.equal(s.submissions.length, 0);
  const data = s.button('確認文字並送 AI');
  await s.send({ data });
  await s.send({ data });
  assert.equal(s.submissions.length, 1);
  assert.equal(s.submissions[0]?.text, '明天下午四點交報告');
  assert.equal(s.submissions[0]?.source, '圖片 OCR');
});
