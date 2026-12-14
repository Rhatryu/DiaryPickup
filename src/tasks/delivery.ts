import type { DatabaseSync } from 'node:sqlite';
import { decode, type Task } from './store.js';

const MAX_RETRIES = 3;

export function createDelivery(
  db: DatabaseSync,
  chat: string,
  now: () => number,
  deliver: (task: Task) => Promise<unknown>,
  onFailure: () => void,
) {
  const due = db.prepare("SELECT * FROM tasks WHERE chat=? AND state='active' AND alarm<=?");
  const claim = db.prepare(
    "UPDATE tasks SET state='sending' WHERE id=? AND state='active' AND alarm=?",
  );
  const failed = db.prepare('UPDATE tasks SET state=?,alarm=?,attempts=attempts+1 WHERE id=?');
  const complete = db.prepare("UPDATE tasks SET state='sent',sent=? WHERE id=?");

  return async function sendDue() {
    for (const task of due.all(chat, now()).map(decode)) {
      // A previous delivery may have yielded while the user rescheduled this task.
      const sent = now();
      if (!claim.run(task.id, task.alarm).changes) continue;
      try {
        await deliver({ ...task, state: 'sent', sent });
      } catch (error) {
        onFailure();
        const err = error as { error_code?: number; parameters?: { retry_after?: number } } | null;
        const retry = err?.error_code === 429 && task.attempts < MAX_RETRIES;
        const delay = err?.parameters?.retry_after ?? 30;
        failed.run(retry ? 'active' : 'unknown', now() + 1000 * delay, task.id);
        console.error('提醒發送異常', task.id, retry ? '稍後重試' : '請確認送達狀態');
        continue;
      }
      complete.run(sent, task.id);
    }
  };
}
