import type { DatabaseSync } from 'node:sqlite';
import { stamp } from './time.js';
import { type Card, type Candidate, type Input } from './model.js';

import { dayOnly } from './schedule.js';

export type Task = {
  id: number;
  card: Card;
  originals: Input[];
  state: string;
  due: number;
  alarm: number;
  sent: number;
  attempts: number;
};
type Row = Record<string, unknown>;
export const confirmed = ['active', 'sent', 'unknown'];

export function decode(row: Row): Task {
  return {
    id: Number(row.id),
    card: JSON.parse(String(row.card)),
    originals: JSON.parse(String(row.originals)),
    state: String(row.state),
    due: Number(row.due),
    alarm: Number(row.alarm),
    sent: Number(row.sent),
    attempts: Number(row.attempts),
  };
}

export function createStore(db: DatabaseSync, chat: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS inbox(chat TEXT PRIMARY KEY, last INTEGER, first TEXT);
    CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,chat TEXT,card TEXT,originals TEXT,
    state TEXT DEFAULT 'draft',due INTEGER,alarm INTEGER,sent INTEGER,attempts INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS alarms ON tasks(chat,state,alarm);`);
  // Record transitions inside the same transaction as the task, including Telegram actions.
  db.exec(`CREATE TABLE IF NOT EXISTS task_events(
    seq INTEGER PRIMARY KEY,chat TEXT,task INTEGER,kind TEXT,at INTEGER,
    prior INTEGER,due INTEGER,alarm INTEGER,previous_alarm INTEGER);
    CREATE INDEX IF NOT EXISTS recent_events ON task_events(chat,at);
    CREATE TRIGGER IF NOT EXISTS task_drafted AFTER INSERT ON tasks WHEN NEW.state='draft'
    BEGIN
      INSERT INTO task_events(chat,task,kind,at,prior)
      VALUES(NEW.chat,NEW.id,'draft',CAST(unixepoch('subsec')*1000 AS INTEGER),json_extract(NEW.card,'$.target'));
    END;
    CREATE TRIGGER IF NOT EXISTS task_changed AFTER UPDATE ON tasks
    WHEN (NEW.state IN ('done','removed','cancelled','sent','unknown') AND NEW.state<>OLD.state)
       OR (NEW.state='active' AND OLD.state<>'sending' AND (NEW.state<>OLD.state OR NEW.alarm IS NOT OLD.alarm))
    BEGIN
      INSERT INTO task_events(chat,task,kind,at,prior,due,alarm,previous_alarm)
      VALUES(NEW.chat,NEW.id,CASE WHEN NEW.state='active' AND OLD.state<>'draft' THEN 'alarm'
        WHEN NEW.state='active' AND json_extract(NEW.card,'$.target')>0 THEN 'moved'
        ELSE NEW.state END,CAST(unixepoch('subsec')*1000 AS INTEGER),
        json_extract(NEW.card,'$.target'),NEW.due,NEW.alarm,OLD.alarm);
    END;`);
  db.prepare("UPDATE tasks SET state='unknown' WHERE chat=? AND state='sending'").run(chat);
  let inTransaction = false;
  function atomic<T>(fn: () => T) {
    // Batch operations own the outer transaction. Let failures propagate for rollback.
    if (inTransaction || db.isTransaction) return fn();
    db.exec('BEGIN IMMEDIATE');
    inTransaction = true;
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction !== false) db.exec('ROLLBACK');
      throw error;
    } finally {
      inTransaction = false;
    }
  }
  function get(id: number) {
    const row = db.prepare('SELECT * FROM tasks WHERE chat=? AND id=?').get(chat, id);
    return row && decode(row);
  }
  function candidates(specific?: number): Candidate[] {
    return db
      .prepare(
        `SELECT * FROM tasks WHERE chat=? AND state IN ('active','sent','unknown','draft')
      AND coalesce(json_extract(card,'$.unlinked'),0)=0 AND (state<>'draft' OR coalesce(json_extract(card,'$.target'),0)=0)
      AND (? IS NULL OR id=?) ORDER BY id DESC LIMIT 20`,
      )
      .all(chat, specific ?? null, specific ?? null)
      .map(decode)
      .map((t) => ({
        id: t.id,
        title: t.card.title,
        deadlines: dayOnly(t.card)
          ? [t.card.partialDate!]
          : t.due
            ? [stamp(t.due)]
            : t.card.dates.map(stamp),
      }));
  }
  function discardChanges(id: number) {
    db.prepare(
      "UPDATE tasks SET state='cancelled' WHERE chat=? AND state='draft' AND json_extract(card,'$.target')=?",
    ).run(chat, id);
  }
  function close(t: Task, state: 'done' | 'cancelled' | 'removed' | 'replaced') {
    const changed = db
      .prepare('UPDATE tasks SET state=? WHERE chat=? AND id=? AND state=?')
      .run(state, chat, t.id, t.state);
    if (changed.changes) discardChanges(t.id);
    return !!changed.changes;
  }
  function draft(card: Card, inputs: Input[], prior?: Task) {
    if (prior?.state === 'draft' && !close(prior, 'replaced')) throw Error('stale draft');
    if (card.target) discardChanges(card.target);
    const originals = prior ? [...prior.originals, ...inputs] : inputs;
    const id = Number(
      db
        .prepare('INSERT INTO tasks(chat,card,originals) VALUES(?,?,?)')
        .run(chat, JSON.stringify(card), JSON.stringify(originals)).lastInsertRowid,
    );
    return get(id)!;
  }
  function activate(t: Task, due: number, alarm: number) {
    return atomic(() => {
      if (t.card.target) {
        const old = get(t.card.target);
        if (!old || (t.card.reopen ? old.state !== 'done' : !confirmed.includes(old.state)))
          return false;
        db.prepare("UPDATE tasks SET state='replaced' WHERE id=? AND chat=?").run(old.id, chat);
      }
      if (
        !db
          .prepare(
            "UPDATE tasks SET state='active',due=?,alarm=? WHERE chat=? AND id=? AND state='draft'",
          )
          .run(due, alarm, chat, t.id).changes
      )
        throw Error('stale draft');
      if (t.card.target) discardChanges(t.card.target);
      return true;
    });
  }
  return { get, atomic, candidates, draft, activate, close };
}

// The model proposes a link. Only the owner can confirm replacement.

export function merge(card: Card, prior: Task) {
  const old = prior.card;
  card.title = old.title;
  if (card.notes === '無') card.notes = old.notes;
  if (card.leadMinutes === undefined && card.reminderAt === undefined) {
    card.leadMinutes = old.leadMinutes;
    if (prior.state === 'draft' && old.missing) card.reminderAt = old.reminderAt;
  }
  if (prior.state === 'draft') {
    card.target = old.target;
    if (!old.missing && card.dates.length && old.dates[0] !== card.dates.at(-1)) {
      card.dates = [old.dates[0]!, card.dates.at(-1)!];
      card.sources = [old.sources[0]!, card.sources.at(-1)!];
    } else if (old.missing && card.dates.length === 1) {
      card.sources = [[...new Set([...old.sources, ...card.sources])].join('、')];
    }
  } else {
    card.target = prior.id;
    if (dayOnly(old)) return;
    const choices = card.dates
      .map((date, i) => ({ date, source: card.sources[i]! }))
      .filter((x) => x.date !== prior.due);
    if (!card.missing) {
      card.dates = choices.map((x) => x.date);
      card.sources = choices.map((x) => x.source);
    }
  }
}
