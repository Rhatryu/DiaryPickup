import { dateMs, stamp, type Card } from './extract.js';
import { confirmed, type createStore, type Task } from './tasks.js';
import { alarmFor, dayOnly, deadline } from './schedule.js';

export class WebTaskError extends Error {}
type Store = ReturnType<typeof createStore>;
type Edit = { id: number; date: string; time: string; clock?: number; lead?: number | null };
type Choice = { id: number; choice: 0 | 1 | 'cancel' };

export function webTasks(
  store: Store,
  now: () => number,
  demo: number,
  preview: (t: Task) => Promise<void>,
  send: (text: string) => Promise<unknown>,
  notifyActive: (t: Task) => Promise<void>,
) {
  // Never modify a card behind an existing Telegram confirmation button.
  async function editDate(edit: Edit) {
    if (
      !edit ||
      !Number.isSafeInteger(edit.id) ||
      typeof edit.date !== 'string' ||
      typeof edit.time !== 'string'
    )
      throw new WebTaskError('請填寫日期。');
    const t = store.get(edit.id);
    if (!t || !(t.state === 'draft' || confirmed.includes(t.state)))
      throw new WebTaskError('任務狀態已變更，請重新整理。');
    const date = edit.date.replaceAll('-', '/'),
      time = edit.time,
      n = now();
    let due: number;
    try {
      due = dateMs(date + ' ' + (time || '00:00'));
    } catch {
      throw new WebTaskError('請確認日期及時間格式。');
    }
    if (time ? due <= n : date < stamp(n).slice(0, 10))
      throw new WebTaskError('請選擇尚未過去的期限。');
    const target = t.state === 'draft' ? t.card.target : t.id;
    const old = target ? store.get(target) : undefined;
    if (target && (!old || !(t.card.reopen ? old.state === 'done' : confirmed.includes(old.state))))
      throw new WebTaskError('原任務已變更，請重新整理。');
    if (old && !t.card.reopen && old.due === due && !!dayOnly(old.card) === !time)
      throw new WebTaskError('與目前排程相同，請選其他日期或時間。');
    if (t.card.unlinked) throw new WebTaskError('請先選擇任務');
    if (
      edit.lead != null &&
      edit.lead !== t.card.leadMinutes &&
      ![0, 10, 60, 1440].includes(edit.lead)
    )
      throw new WebTaskError('提醒設定無效');
    const lead = edit.lead === undefined ? t.card.leadMinutes : (edit.lead ?? undefined);
    if (time && lead !== undefined && due - lead * 60000 <= n)
      throw new WebTaskError('原提醒時間已過，請重選提前時間。');
    const clock = edit.clock;
    if (clock !== undefined && ![9, 12, 18, 20].includes(clock))
      throw new WebTaskError('提醒時刻無效');
    const reminderAt = !time && clock !== undefined ? due + clock * 3600000 : undefined;
    if (reminderAt !== undefined && reminderAt <= n)
      throw new WebTaskError('提醒時間已過，請重選。');
    const card: Card = {
      ...t.card,
      reopen: t.state === 'draft' && t.card.reopen,
      target,
      sources: ['手動修改'],
      dates: time ? [due] : [],
      partialDate: time ? undefined : date,
      partialTime: undefined,
      missing: time ? undefined : 'time',
      leadMinutes: time ? lead : undefined,
      reminderAt,
    };
    const draft = store.atomic(() =>
      store.draft(
        card,
        [{ source: '網頁修改', text: date + ' ' + (time || '截止時刻未定'), at: n }],
        t,
      ),
    );
    const notified = await preview(draft).then(
      () => true,
      () => false,
    );
    return { id: draft.id, notified };
  }
  async function batch(actions: Choice[]) {
    if (!Array.isArray(actions) || actions.length < 1 || actions.length > 10)
      throw new WebTaskError('每次請選取 1 到 10 件草稿。');
    const n = now();
    const results = store.atomic(() =>
      actions.map((item) => {
        if (!item || !Number.isSafeInteger(item.id) || ![0, 1, 'cancel'].includes(item.choice))
          throw new WebTaskError('選項無效。');
        const t = store.get(item.id);
        if (t?.state !== 'draft')
          throw new WebTaskError('草稿已變更，本次未套用。請核對最新內容。');
        if (item.choice === 'cancel') {
          store.close(t, 'cancelled');
          return (t.card.target ? '保留原期限' : '取消草稿') + ' · ' + t.card.title;
        }
        if (t.card.unlinked) throw new WebTaskError('請先選擇任務');
        const c = t.card,
          day = dayOnly(c);
        const due = day && item.choice === 0 ? dateMs(day + ' 00:00') : c.dates[item.choice];
        if (!due) throw new WebTaskError('請先補齊「' + c.title + '」的期限。');
        const alarm = alarmFor(c, due, n, demo);
        if (alarm <= n || alarm > (day ? due + 86400000 - 1 : due))
          throw new WebTaskError('「' + c.title + '」期限或提醒無效，請修改後再確認。');
        if (!store.activate(t, due, alarm)) throw new WebTaskError('原任務已變更，本次未套用。');
        return (
          (c.target ? '已改期' : '已建立') +
          ' #' +
          t.id +
          ' ' +
          c.title +
          ' · ' +
          deadline(c, due) +
          '，提醒 ' +
          stamp(alarm)
        );
      }),
    );
    // Send only after commit. A Telegram failure must not roll back a valid schedule.
    const first = actions[0]!;
    const delivery =
      actions.length === 1 && first.choice !== 'cancel'
        ? notifyActive(store.get(first.id)!)
        : send(results.join('\n').slice(0, 3900) + '\n/list 查看任務');
    const notified = await delivery.then(
      () => true,
      () => false,
    );
    return { notified };
  }
  return { editDate, batch };
}
