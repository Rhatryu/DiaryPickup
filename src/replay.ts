import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Bot } from 'grammy';
import type { InlineKeyboardMarkup, Message } from 'grammy/types';
import { dateMs, stamp } from './tasks/time.js';
import { extractTasks } from './ai/extract.js';
import { createOpenAIClient } from './ai/openai.js';
import { install } from './bot/pickup.js';

const student = { id: 22, first_name: '小晴', is_bot: false };
const chat = { id: student.id, type: 'private' as const, first_name: student.first_name };
const botUser = {
  id: 1,
  first_name: '拾訊',
  username: 'pickup_offline_bot',
  is_bot: true as const,
};
const original = '課程公告：期末專題簡報每組一份 PDF，請由組長在 2026/12/18 18:00 前上傳。';
const change = '助教補充：同一份期末專題簡報改到 2026/12/21 18:00 截止。';
const title = '上傳期末專題簡報';

// Only the model and Telegram transport are simulated. The app still parses
// each completion and uses its normal handlers and SQLite scheduler.

async function completion(_url: unknown, init: { body: string }) {
  const request = JSON.parse(init.body);
  const { messages, candidates } = JSON.parse(request.messages.at(-1).content);
  const input = messages.at(-1).text;
  assert.ok(input === original || input === change, '遇到展示情境以外的訊息');
  const edited = input === change;
  if (edited)
    assert.ok(
      candidates.some((c: { id: number }) => c.id === 1),
      '缺少已建立的任務',
    );
  const task = {
    title,
    notes: '每組一份 PDF，由組長上傳',
    category: '課業',
    target: edited ? 1 : 0,
    deadlines: [
      {
        day: edited ? '2026/12/21' : '2026/12/18',
        time: '18:00',
        source: edited ? '助教補充' : '課程公告',
        message: 0,
      },
    ],
    reminderDay: '',
    reminderTime: '',
    reminderMessage: 0,
    leadMinutes: null,
  };
  const content = JSON.stringify({ tasks: [task] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

const client = createOpenAIClient({
  apiKey: 'offline',
  fetch: completion as unknown as Parameters<typeof createOpenAIClient>[0]['fetch'],
});
const bot = new Bot('1:offline', {
  botInfo: {
    ...botUser,
    can_join_groups: true,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
    can_connect_to_business: false,
    has_main_web_app: false,
    supports_guest_queries: false,
    needs_inline_query_location: false,
    has_topics_enabled: false,
    allows_users_to_create_topics: false,
    has_topic_sidebar: false,
    can_manage_bots: false,
    supports_join_request_queries: false,
  },
});
const db = new DatabaseSync(':memory:');
let time = dateMs('2026/12/13 09:00');
let seq = 0;
const ticks: string[] = [];
const buttons = new Map<string, { message: Message.TextMessage; label: string }>();
const tick = install(
  bot,
  db,
  String(student.id),
  (inputs, candidates) => extractTasks(client, 'test', inputs, candidates),
  0,
  () => time,
);

function show(who: string, text: string) {
  console.log('\n' + stamp(time) + '  ' + who + '\n' + text);
}

bot.api.config.use(async (_previous, method, payload) => {
  if (method === 'answerCallbackQuery' || method === 'editMessageReplyMarkup') {
    return { ok: true, result: true } as never;
  }
  assert.equal(method, 'sendMessage');
  const { chat_id, text, reply_markup } = payload as {
    chat_id: string;
    text: string;
    reply_markup?: InlineKeyboardMarkup;
  };
  assert.equal(String(chat_id), String(student.id));
  const message = { message_id: ++seq, date: time / 1000, chat, from: botUser, text };
  const labels: string[] = [];
  for (const button of reply_markup?.inline_keyboard.flat() ?? []) {
    if (!('callback_data' in button)) continue;
    buttons.set(button.callback_data, { message, label: button.text });
    labels.push('〔' + button.text + '〕');
  }
  show('拾訊', [text, labels.join(' ')].filter(Boolean).join('\n'));
  ticks.push(text);
  return { ok: true, result: message } as never;
});

async function send(text: string) {
  show('小晴', text);
  const message = { message_id: ++seq, date: time / 1000, chat, from: student, text };
  await bot.handleUpdate({ update_id: seq, message });
}

async function choose(data: string) {
  const button = buttons.get(data);
  assert.ok(button, '找不到預期的操作按鈕 ' + data);
  show('小晴', '點選「' + button.label + '」');
  await bot.handleUpdate({
    update_id: ++seq,
    callback_query: {
      id: String(seq),
      from: student,
      chat_instance: 'offline',
      message: button.message,
      data,
    },
  });
}

async function verifyDelivery(when: string, expected: number) {
  time = dateMs(when);
  const before = ticks.length;
  await tick();
  await tick();
  assert.equal(ticks.length - before, expected, '同一時間重複掃描應只送出預期數量的提醒');
  if (expected) assert.ok(ticks.at(-1)?.includes('2026/12/21'));
  show(
    '檢核通過',
    expected ? '新排程送出 1 則提醒，重複掃描沒有重送。' : '原排程已停用，送出 0 則提醒。',
  );
}

try {
  console.log(
    '拾訊 Pickup｜公告改期離線展示\n台北時間，模擬 Telegram 與 OpenAI 回應，使用記憶體資料庫。',
  );
  await send(original);
  await choose('0:1');
  time = dateMs('2026/12/13 16:30');
  await send(change);
  await choose('0:2');
  await verifyDelivery('2026/12/18 17:00', 0);
  await verifyDelivery('2026/12/21 17:00', 1);
  time = dateMs('2026/12/21 17:05');
  await choose('done:2');
  await send('/list');
  assert.equal(db.prepare('SELECT state FROM tasks WHERE id=2').get()?.state, 'done');
  assert.equal(ticks.at(-1), '目前沒有未完成任務。');
  console.log('\n檢核通過 · 改期後僅提醒一次，小晴已完成任務。');
} finally {
  db.close();
}
