import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { makeBrief, writer } from '../src/ai/brief.js';
import { overview } from '../src/web/dashboard.js';
import { createStore } from '../src/tasks/store.js';
import { createOpenAIClient } from '../src/ai/openai.js';
import { dateMs } from '../src/tasks/time.js';

const at = dateMs('2026/12/13 09:00');
const item = (id: number, due: string, state = 'active') => ({
  id,
  due,
  title: '作業' + id,
  notes: '不應傳送的個資',
  source: '私密群組',
  originals: [{ at: '', text: '私訊內容', source: '私密群組' }],
  category: '課業',
  state,
  options: [],
  alarm: '',
  before: undefined,
  timing: '',
});
const answer = { summary: '先準備作業。', focus: [{ id: 1, reason: '先核對附件' }] };

test('每日摘要合併同時請求，同日相同內容重用，跨日或改期重新生成', async () => {
  let calls = 0;
  const brief = makeBrief(async () => {
    calls++;
    return answer;
  });
  const tasks = [item(1, '2026/12/15 17:00')];
  const results = await Promise.all([brief(tasks, at), brief(tasks, at)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0]?.mode, 'ai');
  await brief(tasks, at + 60000);
  assert.equal(calls, 1);
  await brief(tasks, at + 86400000);
  assert.equal(calls, 2);
  await brief([item(1, '2026/12/16 17:00')], at + 86400000);
  assert.equal(calls, 3);
});

test('優先序按有效截止排序，排除已完成和未確認，只有日期不補午夜', async () => {
  const brief = makeBrief();
  const result = await brief(
    [
      item(1, '2026/12/14 18:00'),
      item(2, '2026/12/12 17:00'),
      item(3, '2026/12/13（截止時刻未公布）'),
      item(4, '', 'draft'),
      item(5, '2026/12/12 14:00', 'done'),
    ],
    at,
  );
  assert.deepEqual(
    result.focus.map((t) => t.id),
    [2, 3, 1],
  );
  assert.match(result.focus[1]!.reason, /核對/);
});

test('模型失敗或引用不存在的任務時用本機摘要，空清單不呼叫模型', async () => {
  let calls = 0;
  const brief = makeBrief(async () => {
    calls++;
    if (calls === 1) throw Error('timeout');
    return answer;
  });
  const tasks = [item(2, '2026/12/14 18:00')];
  await brief([], at);
  assert.equal(calls, 0);
  await brief(tasks, at);
  await brief(tasks, at + 20000);
  assert.equal(calls, 1);
  const fallback = await brief(tasks, at + 310000);
  assert.equal(calls, 2);
  assert.equal(fallback.mode, 'offline');
  assert.equal(fallback.focus[0]?.id, 2);
});

test('OpenAI 摘要使用結構化輸出，不傳備註、群組名稱、原文或已完成項目', async () => {
  let payload = '';
  const client = createOpenAIClient({
    apiKey: 'test',
    fetch: (async (_url: unknown, init: { body: string }) => {
      payload = init.body;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }),
        { headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as Parameters<typeof createOpenAIClient>[0]['fetch'],
  });
  const result = await makeBrief(writer(client, 'test'))(
    [item(1, '2026/12/14 18:00'), item(2, '', 'done')],
    at,
  );
  assert.equal(result.mode, 'ai');
  assert.match(payload, /json_schema/);
  assert.match(payload, /作業1/);
  assert.doesNotMatch(payload, /私密群組|私訊內容|不應傳送的個資|作業2/);
});

test('異動紀錄區分改期建議與確認，回滾不留紀錄，七天後隱藏並隔離帳號', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = createStore(db, '22');
  db.exec(
    'CREATE TABLE input_watch(scope TEXT); CREATE TABLE input_reviews(scope TEXT,expires INTEGER,kind TEXT,source TEXT,body TEXT)',
  );
  const events = (chat = '22', now = Date.now()) => overview(db, chat, 'test', now).events;
  const old = store.draft({ title: '作業', notes: '', sources: ['公告'], dates: [at] }, []);
  store.activate(old, at, at - 3600000);
  const next = store.draft({ ...old.card, target: old.id, dates: [at + 86400000] }, []);
  assert.equal(events()[0]?.kind, 'draft');
  assert.throws(() =>
    store.atomic(() => {
      store.activate(next, at + 86400000, at);
      throw Error('rollback');
    }),
  );
  assert.equal(events()[0]?.kind, 'draft');
  store.activate(next, at + 86400000, at);
  assert.equal(events()[0]?.kind, 'moved');
  assert.equal(events()[0]?.before, '2026/12/13 09:00');
  assert.equal(events()[0]?.after, '2026/12/14 09:00');
  assert.deepEqual(events('23'), []);
  assert.deepEqual(events('22', Date.now() + 8 * 86400000), []);
});
