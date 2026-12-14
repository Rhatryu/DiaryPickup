import { InlineKeyboard } from 'grammy';
import type { Task } from '../tasks/store.js';

export function controls(t: Task) {
  const keys = new InlineKeyboard().text('已完成', 'done:' + t.id);
  if (t.state === 'sent') keys.text('延後 10 分鐘', 'later:' + t.id + ':' + t.sent);
  if (t.card.target && !t.card.reopen) keys.row().text('復原改期', 'undo:' + t.id);
  return keys
    .row()
    .text('查看原文', 'source:' + t.id)
    .text('調整提醒', 'adjust:' + t.id)
    .row()
    .text('移除任務', 'remove:' + t.id);
}
