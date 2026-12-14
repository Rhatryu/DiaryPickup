import type { DatabaseSync } from 'node:sqlite';
import { stamp } from './time.js';
import { type Card } from './model.js';
import { confirmed, decode, merge, type Task, type createStore } from './store.js';
import { dayOnly, deadline } from './schedule.js';
import { TaskError } from './actions.js';

export function evidence(t: Task) {
  return t.originals
    .slice(-2)
    .map((i) => {
      const pieces = i.text
        .split(/[，。；\r\n]/)
        .map((s) => s.trim())
        .filter((s) => !s.includes('開放繳交'));
      const line =
        pieces.find(
          (x) => /改期|延至|改到|截止|繳交|集合|延期|期限/.test(x) && /\d|明天|週/.test(x),
        ) ?? pieces.find((x) => /\d+月|\d+\/\d+|明天|週/.test(x));
      return line ? i.source + ' · ' + line.trim().slice(0, 150) : '';
    })
    .filter(Boolean);
}

export function extras(
  db: DatabaseSync,
  chat: string,
  store: ReturnType<typeof createStore>,
  now: () => number,
  send: (s: string) => Promise<unknown>,
) {
  db.exec('CREATE TABLE IF NOT EXISTS daily(chat TEXT PRIMARY KEY, clock TEXT,last TEXT)');
  let checked = 0,
    error = '';
  const active = () =>
    db
      .prepare(
        "SELECT * FROM tasks WHERE chat=? AND state IN ('active','sent','unknown') ORDER BY due",
      )
      .all(chat)
      .map(decode);
  const setting = () => db.prepare('SELECT * FROM daily WHERE chat=?').get(chat);
  function health() {
    return {
      clock: String(setting()?.clock || ''),
      last: checked ? stamp(checked) : '',
      ok: !!checked && now() - checked < 30000,
      error,
    };
  }
  function daily(clock: string) {
    if (typeof clock !== 'string' || (clock && !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)))
      throw new TaskError('請使用 HH:mm');
    db.prepare(
      'INSERT INTO daily(chat,clock) VALUES(?,?) ON CONFLICT(chat) DO UPDATE SET clock=excluded.clock',
    ).run(chat, clock);
  }
  async function pulse() {
    const n = now();
    if (checked && n - checked < 10000) return;
    checked = n;
    const d = setting(),
      day = stamp(n).slice(0, 10);
    if (!d?.clock || stamp(n).slice(11) < String(d.clock) || d.last === day) return;
    db.prepare('UPDATE daily SET last=? WHERE chat=?').run(day, chat);
    const items = active().filter((t) => stamp(t.due).slice(0, 10) <= day);
    const pending = db
      .prepare("SELECT count(*) AS n FROM tasks WHERE chat=? AND state='draft'")
      .get(chat)!;
    try {
      await send(
        [
          day + ' 今日及逾期待辦 ' + items.length + ' 件',
          ...items.slice(0, 12).map((t) => deadline(t.card, t.due) + ' ' + t.card.title),
          '待確認草稿 ' + pending.n + ' 件 · /list',
        ].join('\n'),
      );
      error = '';
    } catch {
      error = '每日摘要傳送失敗';
    }
  }
  function oldDate(t: Task, c: Card) {
    let id = t.card.target,
      upper = t.id;
    while (id) {
      const prev = store.get(id);
      if (!prev || prev.id >= upper) break;
      if (c.dates.includes(prev.due) || (dayOnly(c) && dayOnly(c) === dayOnly(prev.card)))
        return true;
      upper = prev.id;
      id = prev.card.target;
    }
    return false;
  }
  function link(id: number, target: number) {
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(target))
      throw new TaskError('任務編號無效');
    const draft = store.get(id),
      old = target ? store.get(target) : undefined;
    if (
      draft?.state !== 'draft' ||
      !draft.card.unlinked ||
      !Number.isSafeInteger(target) ||
      (target && (!old || !confirmed.includes(old.state)))
    )
      throw new TaskError('任務已變更，請重新選擇。');
    const c = { ...draft.card, unlinked: false, target };
    if (old) {
      merge(c, old);
      if ((!c.dates.length && !c.missing) || (dayOnly(c) && dayOnly(c) === dayOnly(old.card)))
        throw new TaskError('期限相同，不需重排。');
      c.repeated = oldDate(old, c);
    }
    return store.atomic(() => {
      store.close(draft, 'replaced');
      return store.draft(c, draft.originals, old);
    });
  }
  function undo(id: number) {
    const t = store.get(id);
    if (!t) throw new TaskError('找不到任務');
    const done = t.state === 'done';
    const prior = done
      ? t
      : t.card.target && confirmed.includes(t.state)
        ? store.get(t.card.target)
        : undefined;
    if (!prior || (!done && (prior.state !== 'replaced' || t.card.reopen)))
      throw new TaskError('無法復原這個版本');
    const day = dayOnly(prior.card);
    const card: Card = {
      ...prior.card,
      target: id,
      reopen: done,
      dates: day ? [] : [prior.due],
      sources: ['復原預覽'],
      repeated: false,
    };
    if (card.reminderAt !== undefined && card.reminderAt <= now()) card.reminderAt = undefined;
    return store.atomic(() => store.draft(card, [], t));
  }
  function calendar() {
    const utc = (n: number) => new Date(n).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Pickup//TW//ZH'];
    for (const t of active()) {
      const day = dayOnly(t.card);
      lines.push(
        'BEGIN:VEVENT',
        'UID:pickup-' + t.id + '@localhost',
        'DTSTAMP:' + utc(now()),
        day ? 'DTSTART;VALUE=DATE:' + day.replaceAll('/', '') : 'DTSTART:' + utc(t.due),
        'SUMMARY:' + t.card.title.replace(/([\\,;])/g, '\\$1').replace(/[\r\n]+/g, ' '),
        'END:VEVENT',
      );
    }
    return [...lines, 'END:VCALENDAR', '']
      .map((l) => (Buffer.byteLength(l) <= 75 ? l : l.match(/.{1,18}/gu)?.join('\r\n ') || ''))
      .join('\r\n');
  }
  return {
    health,
    daily,
    pulse,
    active,
    link,
    oldDate,
    undo,
    calendar,
    failed: () => {
      error = '最近一次提醒傳送異常';
    },
  };
}
