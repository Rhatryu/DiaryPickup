import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Bot } from 'grammy';
import { install } from '../src/bot/pickup.js';
import { dateMs } from '../src/tasks/time.js';
import { type Card, type Input } from '../src/tasks/model.js';
import { period } from '../src/tasks/schedule.js';

const at = (date: string) => dateMs('2026/12/' + date);
const task = (title: string, day = '15 18:00'): Card => ({
  title,
  notes: '記得帶講義',
  sources: ['公告'],
  dates: [at(day)],
});
const partial = (title: string): Card => ({
  ...task(title),
  dates: [],
  missing: 'time',
  partialDate: '2026/12/14',
});

function setup(t: TestContext, demo = 0) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const bot = new Bot('1:test', {
    botInfo: { id: 1, is_bot: true, username: 'test', first_name: 'test' } as never,
  });
  const out: string[] = [],
    inputs: Input[][] = [];
  const model = { cards: [] as Card[] };
  let seq = 0,
    time = at('13 10:00'),
    failure = 0;
  bot.api.config.use(async (_, method, payload) => {
    if (method === 'sendMessage') {
      if (failure) throw { error_code: failure, parameters: { retry_after: 5 } };
      out.push((payload as { text: string }).text);
    }
    return { ok: true, result: true } as never;
  });
  const tick = install(
    bot,
    db,
    '22',
    async (messages) => {
      inputs.push(messages);
      return structuredClone(model.cards);
    },
    demo,
    () => time,
  );
  async function push(text: string, cb = false) {
    const from = { id: 22, is_bot: false, first_name: 'A' };
    const message = {
      message_id: ++seq,
      date: time / 1000,
      chat: { type: 'private', id: 22 },
      from,
      text,
    };
    await bot.handleUpdate({
      update_id: seq,
      ...(cb
        ? { callback_query: { id: String(seq), from, message, data: text, chat_instance: 'x' } }
        : { message }),
    } as never);
  }
  return {
    db,
    out,
    inputs,
    model,
    push,
    click: (key: string) => push(key, true),
    last: () => out.at(-1)!,
    get: (id: number) => db.prepare('SELECT * FROM tasks WHERE id=?').get(id)!,
    setFailure: (code: number) => (failure = code),
    go: async (ms: number) => {
      time = ms;
      await tick();
    },
    notices: () => out.filter((s) => s.startsWith('提醒你')).length,
  };
}

test('多件分卡，跨午夜補時間不改原日期，不二次呼叫 AI', async (t) => {
  const s = setup(t);
  s.model.cards = [partial('報告'), task('會議')];
  await s.push('明天交報告，15 日 18:00 開會');
  assert.match(s.out[0]!, /2 件/);
  await s.click('0:2');
  await s.go(at('14 00:05'));
  await s.push('18:00');
  assert.match(s.last(), /12\/14 18:00/);
  assert.equal(s.inputs.length, 1);
  await s.click('0:3');
  assert.equal(s.get(3).due, at('14 18:00'));
  assert.equal(s.get(1).state, 'replaced');
  assert.equal(s.get(2).state, 'active');
  await s.click('source:3');
  assert.match(s.out.at(-2)!, /明天交報告/);
  assert.match(s.last(), /18:00/);
});

test('兩個缺漏需指定，補齊與重設不誤刪已確認任務', async (t) => {
  const s = setup(t);
  s.model.cards = [partial('甲'), partial('乙')];
  await s.push('甲乙都在明天');
  await s.push('13:00');
  assert.match(s.last(), /fill/);
  await s.push('/fill 2 14:30');
  await s.click('0:3');
  await s.push('/reset');
  assert.equal(s.get(1).state, 'cancelled');
  assert.equal(s.get(3).state, 'active');
  assert.equal(s.get(3).due, at('14 14:30'));
});

test('提醒時刻獨立於截止，錯過指定提醒需重選，舊草稿按鈕失效', async (t) => {
  const s = setup(t, 10);
  s.model.cards = [
    { ...task('首場'), reminderAt: at('13 09:00') },
    { ...task('次場'), leadMinutes: 20 },
  ];
  await s.push('兩場活動');
  await s.click('0:1');
  assert.equal(s.get(1).state, 'draft');
  await s.click('adjust:1');
  await s.click('lead:1:10');
  await s.click('0:1');
  assert.equal(s.get(3).state, 'draft');
  await s.click('0:3');
  await s.click('0:2');
  assert.equal(s.get(3).alarm, at('15 17:50'));
  assert.equal(s.get(2).alarm, at('15 17:40'));
  assert.match(s.last(), /同時截止/);
  await s.click('lead:3:0');
  assert.equal(s.get(3).alarm, s.get(3).due);
});

test('延後按鈕綁定到該次通知，重按不重排，完成即停發', async (t) => {
  const s = setup(t);
  s.model.cards = [task('準備簡報')];
  await s.push('建立');
  await s.click('0:1');
  await s.go(at('15 17:00'));
  const key = 'later:1:' + s.get(1).sent;
  await s.click(key);
  await s.click(key);
  assert.equal(s.get(1).alarm, at('15 17:10'));
  await s.go(at('15 17:10'));
  await s.click(key);
  assert.equal(s.get(1).state, 'sent');
  assert.equal(s.notices(), 2);
  await s.click('later:1:' + s.get(1).sent);
  await s.click('done:1');
  await s.go(at('15 18:00'));
  assert.equal(s.notices(), 2);
});

test('二次確認移除，連帶失效改期草稿', async (t) => {
  const s = setup(t);
  s.model.cards = [task('預約')];
  await s.push('建立');
  await s.click('0:1');
  s.model.cards = [{ ...task('預約', '21 10:00'), target: 1 }];
  await s.push('改期');
  await s.click('remove:1');
  assert.equal(s.get(1).state, 'active');
  await s.click('erase:1');
  await s.click('0:2');
  assert.equal(s.get(1).state, 'removed');
  assert.equal(s.get(2).state, 'cancelled');
  await s.go(at('22 10:00'));
  assert.equal(s.notices(), 0);
});

test('本週從週一開始，台北日界查詢不呼叫 AI，清單可翻頁', async (t) => {
  const s = setup(t);
  s.model.cards = [
    task('這週的', '13 23:59'),
    task('下週的', '14 00:00'),
    ...['甲', '乙', '丙', '丁'].map((x) => task(x)),
  ];
  await s.push('六件事');
  for (let i = 1; i <= 6; i++) await s.click('0:' + i);
  await s.push('這週還有什麼沒做？');
  assert.match(s.last(), /這週的/);
  await s.push('明天有哪些待辦？');
  assert.match(s.last(), /下週的/);
  await s.push('/list');
  assert.match(s.last(), /其他待辦/);
  await s.click('page:全部:1');
  assert.match(s.last(), /丁/);
  assert.equal(s.inputs.length, 1);
  assert.equal(period('本週要交什麼', at('13 10:00'))?.start, at('07 00:00'));
  assert.equal(period('下週有哪些任務', at('13 10:00'))?.end, at('21 00:00'));
});

test('待補的改期仍保留舊提醒，確認後只執行新排程', async (t) => {
  const s = setup(t);
  s.model.cards = [task('作業')];
  await s.push('建立');
  await s.click('0:1');
  s.model.cards = [{ ...partial('作業'), target: 1 }];
  await s.push('作業提前到明天');
  await s.push('16:00');
  assert.equal(s.get(1).state, 'active');
  await s.click('0:3');
  assert.equal(s.get(1).state, 'replaced');
  await s.go(at('14 15:00'));
  await s.go(at('15 17:00'));
  assert.equal(s.notices(), 1);
});

test('429 按指定秒數重試，傳送狀態不明則避免盲目重送', async (t) => {
  const s = setup(t);
  s.model.cards = [task('甲'), task('乙', '16 18:00')];
  await s.push('建立');
  await s.click('0:1');
  await s.click('0:2');
  s.setFailure(429);
  await s.go(at('15 17:00'));
  assert.equal(s.get(1).alarm, at('15 17:00') + 5000);
  s.setFailure(0);
  await s.go(at('15 17:00') + 5000);
  assert.equal(s.notices(), 1);
  s.setFailure(500);
  await s.go(at('16 17:00'));
  assert.equal(s.get(2).state, 'unknown');
  s.setFailure(0);
  await s.go(at('17 10:00'));
  assert.equal(s.notices(), 1);
});

test('寫入排程失敗時一併回復原任務，不宣告更新成功', async (t) => {
  const s = setup(t);
  s.model.cards = [task('作業')];
  await s.push('建立');
  await s.click('0:1');
  s.model.cards = [{ ...task('作業', '18 18:00'), target: 1 }];
  await s.push('改期');
  s.db.exec(
    "CREATE TRIGGER deny BEFORE UPDATE ON tasks WHEN NEW.id=2 AND NEW.state='active' BEGIN SELECT RAISE(ABORT,'offline fault'); END;",
  );
  await assert.rejects(s.click('0:2'));
  assert.equal(s.get(1).state, 'active');
  assert.equal(s.get(2).state, 'draft');
  assert.doesNotMatch(s.last(), /已更新提醒/);
});

test('只有截止日也能確認，清單與通知不捏造截止時刻', async (t) => {
  const s = setup(t);
  s.model.cards = [{ ...partial('期末報告 PPT'), partialDate: '2027/01/05' }];
  await s.push('開放繳交 2026-11-16 00:00，繳交期限 2027-01-05');
  assert.match(s.last(), /2027\/01\/05 09:00/);
  assert.match(s.last(), /fill 1 18:00/);
  assert.doesNotMatch(s.last(), /明天|00:00|23:59/);
  await s.click('0:1');
  await s.push('/list');
  assert.match(s.last(), /截止時刻未公布/);
  await s.go(dateMs('2027/01/05 08:59'));
  assert.equal(s.notices(), 0);
  await s.go(dateMs('2027/01/05 09:00'));
  assert.equal(s.notices(), 1);
  assert.match(s.last(), /截止時刻未公布/);
});

test('已排日期補截止時間，確認前保留、確認後替換', async (t) => {
  const s = setup(t);
  s.model.cards = [partial('報告')];
  await s.push('明天交報告');
  await s.click('0:1');
  await s.push('/fill 1 18:00');
  assert.match(s.last(), /12\/14 18:00/);
  assert.equal(s.inputs.length, 1);
  assert.equal(s.get(1).state, 'active');
  await s.click('0:2');
  assert.equal(s.get(1).state, 'replaced');
  await s.go(at('14 09:00'));
  assert.equal(s.notices(), 0);
  await s.go(at('14 17:00'));
  assert.equal(s.notices(), 1);
});

test('修改日期型提醒不影響期限，補截止時保留自選提醒', async (t) => {
  const s = setup(t);
  s.model.cards = [partial('統計')];
  await s.push('明天交統計');
  await s.click('0:1');
  await s.click('adjust:1');
  await s.click('clock:1:12');
  assert.equal(s.get(1).alarm, at('14 12:00'));
  await s.push('/fill 1 16:00');
  await s.click('0:2');
  assert.equal(s.get(2).due, at('14 16:00'));
  assert.equal(s.get(2).alarm, at('14 12:00'));
});

test('今天預設時間已過則一分鐘內提醒，過期日不可建立', async (t) => {
  const s = setup(t);
  s.model.cards = [{ ...partial('交報告'), partialDate: '2026/12/13' }];
  await s.push('今天交報告');
  await s.click('0:1');
  assert.equal(s.get(1).alarm, at('13 10:01'));
  await s.go(at('13 10:01'));
  assert.equal(s.notices(), 1);
  await s.go(at('14 10:01'));
  await s.push('昨天交報告');
  assert.match(s.last(), /無法確認/);
});

test('連續收到 429 時最多重試三次', async (t) => {
  const s = setup(t);
  s.model.cards = [task('甲')];
  await s.push('建立');
  await s.click('0:1');
  s.setFailure(429);
  const first = at('15 17:00');
  for (let attempt = 0; attempt < 3; attempt++) {
    await s.go(first + attempt * 5000);
    assert.equal(s.get(1).state, 'active');
  }
  await s.go(first + 15000);
  assert.equal(s.get(1).state, 'unknown');
  s.setFailure(0);
  await s.go(first + 20000);
  assert.equal(s.notices(), 0);
});
