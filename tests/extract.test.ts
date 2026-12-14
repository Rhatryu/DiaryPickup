import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAIClient } from '../src/ai/openai.js';
import { dateMs, stamp } from '../src/tasks/time.js';
import { extractTasks } from '../src/ai/extract.js';

const reference = dateMs('2026/12/13 23:55');
const input = { text: '明天 18:00 交報告', at: reference };
const task = {
  title: '繳交人機互動報告',
  category: '課業',
  target: 0,
  notes: '每組一份',
  deadlines: [{ day: '明天', time: '18:00', source: '', message: 0 }],
  reminderDay: '',
  reminderTime: '',
  reminderMessage: 0,
  leadMinutes: null,
};

function mock(tasks: unknown[], inspect?: (request: string) => void) {
  const fetch = async (_input: unknown, init: { body: string }) => {
    inspect?.(init.body);
    const content = JSON.stringify({ tasks });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return createOpenAIClient({
    apiKey: 'fake',
    fetch: fetch as unknown as Parameters<typeof createOpenAIClient>[0]['fetch'],
  });
}

test('同一則訊息能回傳多項待辦，日期以台北時間為準，分離缺漏欄位', async () => {
  const client = mock(
    [
      task,
      {
        ...task,
        title: '小組開會',
        category: '會議',
        deadlines: [{ day: '下週三', time: '', source: '組員', message: 0 }],
      },
      {
        ...task,
        title: '圖書館還書',
        deadlines: [{ day: '', time: '12:00', source: '', message: 0 }],
      },
      { ...task, title: '整理筆記', deadlines: [{ day: '', time: '', source: '', message: 0 }] },
    ],
    (body) => {
      const request = JSON.parse(body);
      assert.equal(request.response_format.json_schema.strict, true);
      const { messages } = JSON.parse(request.messages[1].content);
      assert.equal(messages[0].received, '2026/12/13 23:55');
      assert.equal(messages[0].source, '語音');
    },
  );
  const cards = await extractTasks(client, 'test', [{ ...input, source: '語音' }]);
  assert.equal(cards.length, 4);
  assert.deepEqual(cards[0]?.dates, [dateMs('2026/12/14 18:00')]);
  assert.deepEqual(cards[0]?.sources, ['語音']);
  assert.equal(cards[1]?.category, '會議');
  assert.equal(cards[1]?.partialDate, '2026/12/16');
  assert.equal(cards[2]?.partialTime, '12:00');
  assert.deepEqual(
    cards.slice(1).map((card) => card.missing),
    ['time', 'date', 'datetime'],
  );
  assert.ok(cards.slice(1).every((card) => !card.dates.length));
});

test('跨午夜補時間保留第一則相對日期，提醒與截止分開', async () => {
  const client = mock([
    { ...task, reminderDay: '今天', reminderTime: '14:00', reminderMessage: 1 },
  ]);
  const cards = await extractTasks(client, 'test', [
    { text: '明天交報告', at: reference },
    { text: '18:00 截止，今天 14:00 提醒', at: dateMs('2026/12/14 00:05') },
  ]);
  assert.deepEqual(cards[0]?.dates, [dateMs('2026/12/14 18:00')]);
  assert.equal(cards[0]?.reminderAt, dateMs('2026/12/14 14:00'));
  assert.equal(cards[0]?.leadMinutes, undefined);
});

test('一張改期卡保留兩個來源與跨年日期，提前或準時提醒皆可', async () => {
  const deadlines = [
    { day: '12/31', time: '18:00', source: '原公告', message: 0 },
    { day: '後天', time: '12:00', source: '助教補充', message: 1 },
  ];
  const client = mock([
    { ...task, deadlines, leadMinutes: 120 },
    { ...task, title: '歸還書籍', leadMinutes: 0 },
  ]);
  const cards = await extractTasks(client, 'test', [
    input,
    { text: '改到後天中午', at: dateMs('2026/12/30 10:00') },
  ]);
  assert.deepEqual(cards[0]?.dates.map(stamp), ['2026/12/31 18:00', '2027/01/01 12:00']);
  assert.deepEqual(cards[0]?.sources, ['原公告', '助教補充']);
  assert.equal(cards[0]?.leadMinutes, 120);
  assert.equal(cards[1]?.leadMinutes, 0);
});

test('合併完全相同的模型輸出並辨認重複期限，無效編號及多重符合保留人工選擇', async () => {
  const candidate = { title: task.title, deadlines: ['2026/12/14 18:00'], id: 5 };
  const client = mock([task, task, { ...task, target: 17, title: '期末考' }]);
  const cards = await extractTasks(client, 'test', [input], [candidate]);
  assert.deepEqual(
    cards.map((card) => card.target),
    [5, -1],
  );
  const duplicate = await extractTasks(
    mock([task]),
    'test',
    [input],
    [candidate, { ...candidate, id: 6 }],
  );
  assert.equal(duplicate[0]?.target, -1);
  const mismatch = await extractTasks(
    mock([{ ...task, target: 6 }]),
    'test',
    [input],
    [candidate, { ...candidate, id: 6, title: '數學報告' }],
  );
  assert.equal(mismatch[0]?.target, -1);
  const change = await extractTasks(mock([{ ...task, target: 5 }]), 'test', [input], [candidate]);
  assert.equal(change[0]?.target, 5);
});

test('錯誤日期、來源索引和負數提醒間隔無法建立排程', async () => {
  const deadline = task.deadlines[0]!;
  for (const change of [{ day: '2/30' }, { time: '25:00' }, { message: 2 }]) {
    const client = mock([{ ...task, deadlines: [{ ...deadline, ...change }] }]);
    await assert.rejects(extractTasks(client, 'test', [input]));
  }
  await assert.rejects(extractTasks(mock([{ ...task, leadMinutes: -30 }]), 'test', [input]));
  assert.deepEqual(await extractTasks(mock([]), 'test', [input]), []);
});

test('民國年校外活動採集合時刻，公告日期、地圖和各站行程不另設提醒', async () => {
  const text = [
    '人氣: 5, 公告日期 12月14日',
    '日期：115年12月21日(一)上午9點20分',
    '澄清路校門口集合，9點30分準時出發',
    '',
    '10:20-11:20田寮月世界及小農市集導覽',
    '11:20-12:20崇德社區、家庭農園導覽',
    '(下車地點-崇德國小https://maps.app.goo.gl/example)',
    '12:20-13:30享用社區餐點',
    '13:30-15:00馬頭山生態導覽',
    '(下車地點-馬頭山自然基地https://maps.app.goo.gl/example2)',
    '15:00賦歸，預計16:00回到正修',
  ].join('\n');
  const client = mock([]);
  const cards = await extractTasks(client, 'test', [{ text, at: reference }]);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0]?.dates, [dateMs('2026/12/21 09:20')]);
  assert.match(cards[0]!.title, /澄清路校門口集合/);
  assert.match(cards[0]!.notes, /9點30分準時出發/);
  assert.match(cards[0]!.notes, /16:00回到正修/);
  await assert.rejects(
    extractTasks(client, 'test', [{ text: text.replace('(一)', '(二)'), at: reference }]),
    /日期與星期不符/,
  );
});
