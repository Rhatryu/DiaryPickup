import type { DatabaseSync } from 'node:sqlite';
import { extras, evidence } from './extras.js';
import { InputFile, InlineKeyboard, type Bot, type Composer, type Context } from 'grammy';
import { dateMs, stamp, type Card, type Input, type Candidate } from './extract.js';
import { installInputs } from './inputs.js';
import { dayOnly, deadline, alarmFor, isFragment, period, withSeconds } from './schedule.js';
import { WebTaskError, webTasks } from './webTasks.js';
import { confirmed, createStore, decode, merge, type Task } from './tasks.js';

type Parse = (inputs: Input[], candidates: Candidate[]) => Promise<Card | Card[] | null>;
const help = [
  '直接傳「明天 18:00 交簡報」，按確認才會安排提醒。一次可傳多件事，缺時間時可直接補「18:00」。',
  '之後傳「簡報改到後天 15:00」，或用 /move 3 明天 18:00 指定改期。原提醒保留到你確認為止。',
  '/list 查看草稿與待辦，/today 今天，/week 本週。可查看原文、調整提醒、完成或移除。',
  '只有日期也能建立，預設當天 09:00 提醒。/fill 3 18:00 補上截止時間。/reset 清除所有待確認內容。/group 查看群組授權。',
  '/web 開啟個人空間。',
  '/status 查看排程、每日摘要與行事曆匯出。',
  '台北時間。預設提前一小時提醒，剩不到一小時則準時。內容儲存在服務主機，文字及近期任務標題、期限送 OpenAI 分析，語音會送出轉錄。',
].join('\n\n');
const specify = '請用 /list 查任務編號，再傳 /move 編號 新日期與時間。';
const invalid = '無法確認未來期限。請傳一件事並寫明日期，例如「明天 18:00 交簡報」。';
const stale = '這個操作已處理或已失效。請用 /list 查看目前狀態。';
const presets = new Map([
  [0, '截止時'],
  [10, '提前 10 分鐘'],
  [60, '提前 1 小時'],
  [1440, '提前 1 天'],
]);

function controls(t: Task) {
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

export function install(
  bot: Bot,
  db: DatabaseSync,
  chat: string,
  parse: Parse,
  demo = 0,
  now = Date.now,
  router: Composer<Context> = bot,
  options?: Parameters<typeof installInputs>[3],
) {
  if (!/^[1-9]\d*$/.test(chat)) throw Error('拾訊需使用個人聊天室數字 ID');
  if (!Number.isInteger(demo) || demo < 0 || demo > 86400)
    throw Error('DEMO_SECONDS 應為 0 至 86400');
  const store = createStore(db, chat);
  const send = (text: string, keys?: InlineKeyboard) =>
    bot.api.sendMessage(chat, text, {
      reply_markup: keys,
      link_preview_options: { is_disabled: true },
    });
  const extra = extras(db, chat, store, now, send);
  const inbox = () => db.prepare('SELECT * FROM inbox WHERE chat=?').get(chat);
  function save(mid?: number) {
    if (mid !== undefined)
      db.prepare('INSERT OR REPLACE INTO inbox VALUES(?,?,NULL)').run(chat, mid);
  }
  function timing(c: Card) {
    if (c.reminderAt !== undefined) return '指定提醒 ' + stamp(c.reminderAt);
    if (c.leadMinutes !== undefined)
      return c.leadMinutes ? '提前 ' + c.leadMinutes + ' 分鐘提醒' : '截止時提醒';
    return demo ? '展示模式，確認後 ' + demo + ' 秒內提醒' : '提前 1 小時提醒，不足時改為準時';
  }
  function timingForDay(c: Card, start: number, n: number, alarm: number) {
    if (c.reminderAt !== undefined) return '指定提醒 ' + stamp(alarm);
    if (demo) return '展示模式，確認後 ' + demo + ' 秒內提醒';
    if (c.leadMinutes !== undefined)
      return '尚無截止時刻，無法計算提前量。暫定提醒 ' + stamp(alarm);
    return start + 9 * 3600000 <= n
      ? '今天 09:00 已過，確認後一分鐘內提醒'
      : '預設提醒 ' + stamp(alarm) + '（台北時間）';
  }
  async function preview(t: Task) {
    const { card: c, id } = t;
    const keys = new InlineKeyboard();
    const before = c.target && !c.reopen ? store.get(c.target) : undefined;
    if (c.unlinked) {
      for (const item of extra.active().slice(0, 8))
        keys
          .text(
            item.card.title.slice(0, 25) + ' ' + deadline(item.card, item.due),
            'link:' + id + ':' + item.id,
          )
          .row();
      keys.text('另建任務', 'link:' + id + ':0').text('略過', 'cancel:' + id);
      await send(
        '這則公告指哪一項？ ' +
          c.title +
          '\n' +
          evidence(t).join('\n') +
          '\n也可用 /link ' +
          id +
          ' 任務編號，或 /move 指定。',
        keys,
      );
      return;
    }
    const status = before
      ? '原截止 ' + deadline(before.card, before.due) + '，確認前保留原排程'
      : '尚未排提醒';
    const lines = [
      '【' + (before ? '改期確認' : '任務草稿') + ' #' + id + '】' + c.title,
      (c.category ? '［' + c.category + '］ ' : '') + c.notes,
      status,
    ];
    if (before?.alarm) lines.push('原提醒 ' + stamp(before.alarm));
    if (c.reopen) lines.push('復原完成，確認前仍維持已完成。');
    lines.push(...evidence(t));
    if (c.repeated) lines.push('注意：此期限曾被取代，請確認是否為舊公告。');
    const date = dayOnly(c);
    if (date) {
      const start = dateMs(date + ' 00:00');
      const n = now();
      const alarm = alarmFor(c, start, n, demo);
      lines.push('截止日期 ' + deadline(c, start), '來源 ' + c.sources[0]);
      if (start + 86400000 <= n) lines.push('日期已過，請重新提供日期。');
      else {
        lines.push(
          timingForDay(c, start, n, alarm),
          '可直接確認，之後可用 /fill ' + id + ' 18:00 補截止時間。',
        );
        keys
          .text(before ? '確認改期 ' + date : '確認建立 ' + date, '0:' + id)
          .row()
          .text('調整提醒', 'adjust:' + id)
          .row();
      }
    } else if (c.missing) {
      const need = { date: '日期', time: '時間', datetime: '日期和時間' }[c.missing];
      lines.push(
        '待補' + need + '｜' + (c.partialDate ?? '日期未定') + ' ' + (c.partialTime ?? '時間未定'),
        '請補上' +
          need +
          '。有多張草稿時請用 /fill ' +
          id +
          (c.partialTime ? ' 明天' : ' 明天 18:00'),
      );
    } else {
      lines.push(
        timing(c),
        (before ? '確認改期？' : c.dates.length > 1 ? '要採用哪個截止時間？' : '確認建立提醒？') +
          '（台北時間）',
      );
      c.dates.forEach((date, i) => {
        const label = c.repeated
          ? '確認改回'
          : before
            ? '改至'
            : c.dates.length === 1
              ? '確認建立'
              : '採用';
        keys.text(label + ' ' + stamp(date), i + ':' + id).row();
        lines.push(
          c.sources[i] + ' · ' + stamp(date) + ' · 提醒 ' + stamp(alarmFor(c, date, now(), demo)),
        );
      });
      keys.text('調整提醒', 'adjust:' + id).row();
    }
    await send(
      lines.join('\n'),
      keys
        .text('查看原文', 'source:' + id)
        .text(before ? '保留原期限' : '取消建立', 'cancel:' + id),
    );
  }

  async function list(name: string, start: number, end: number, page = 0) {
    const rows = db
      .prepare(
        `SELECT * FROM tasks WHERE chat=? AND
      ((state='draft' AND ?='全部') OR (state IN ('active','sent','unknown') AND due>=? AND due<?))
      ORDER BY state='draft' DESC, due, id LIMIT 6 OFFSET ?`,
      )
      .all(chat, name, start, end, page * 5)
      .map(decode);
    if (!rows.length)
      await send(name === '全部' ? '目前沒有未完成任務。' : name + '沒有到期的未完成任務。');
    for (const t of rows.slice(0, 5)) {
      if (t.state === 'draft') {
        await preview(t);
        continue;
      }
      const state =
        t.state === 'active'
          ? '提醒 ' + withSeconds(t.alarm)
          : t.state === 'sent'
            ? '已提醒'
            : '送達狀態未明，請手動確認';
      await send(
        '#' +
          t.id +
          ' ' +
          t.card.title +
          '｜截止 ' +
          deadline(t.card, t.due) +
          '\n' +
          state +
          (dayOnly(t.card) ? '\n補截止時間可用 /fill ' + t.id + ' 18:00' : ''),
        controls(t),
      );
    }
    if (rows.length > 5)
      await send(
        '還有其他待辦。',
        new InlineKeyboard().text('下一頁', 'page:' + name + ':' + (page + 1)),
      );
  }

  async function submit(text: string, at: number, source: string, mid?: number) {
    const command = /^\/(move|fill)\s+#?(\d+)\s+([\s\S]+)$/.exec(text);
    let focus = command ? store.get(Number(command[2])) : undefined;
    const fragment = command?.[3] ?? text;
    if (
      command &&
      (!focus ||
        (command[1] === 'fill'
          ? !focus.card.missing ||
            (focus.state !== 'draft' && !(confirmed.includes(focus.state) && dayOnly(focus.card)))
          : !confirmed.includes(focus.state)))
    ) {
      await send('找不到指定任務，請用 /list 查看編號與狀態。');
      return;
    }
    if (!command && isFragment(text) && mid !== undefined) {
      const pending = db
        .prepare(
          "SELECT * FROM tasks WHERE chat=? AND state='draft' AND json_extract(card,'$.missing') IS NOT NULL LIMIT 2",
        )
        .all(chat);
      if (pending.length > 1) {
        await send('有多件任務待補，請用 /fill 編號 日期 時間 指定。');
        return;
      }
      if (pending[0]) focus = decode(pending[0]);
    }
    const filling = focus?.state === 'draft' || command?.[1] === 'fill';
    const candidates = store.candidates(focus?.id);
    const inputs: Input[] = [{ text, at, source }];
    const legacy = inbox()?.first;
    if (legacy && !focus && mid !== undefined) inputs.unshift(JSON.parse(String(legacy)));
    let cards: Card[];
    try {
      const partial = focus?.card;
      const hm = /^([0-9]{1,2})[:：](\d\d)$/.exec(fragment);
      if (command?.[1] === 'fill' && partial && dayOnly(partial) && !hm) {
        await send('請只填截止時刻，例如 /fill ' + focus!.id + ' 18:00。改日期請用 /move。');
        return;
      }
      if (
        command?.[1] === 'move' &&
        partial &&
        /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/.test(fragment)
      ) {
        cards = [
          {
            title: partial.title,
            category: partial.category,
            notes: partial.notes,
            sources: [source],
            dates: [dateMs(fragment)],
          },
        ];
      } else if (filling && partial?.partialDate && hm) {
        const date = dateMs(partial.partialDate + ' ' + hm[1]!.padStart(2, '0') + ':' + hm[2]);
        cards = [
          {
            ...partial,
            dates: [date],
            missing: undefined,
            partialDate: undefined,
            partialTime: undefined,
          },
        ];
      } else {
        const context: Input[] = !focus
          ? inputs
          : filling
            ? [
                {
                  text: [
                    focus.card.title,
                    focus.card.partialDate,
                    focus.card.partialTime,
                    focus.card.notes,
                  ]
                    .filter(Boolean)
                    .join(' '),
                  source: focus.card.sources[0],
                  at: focus.originals[0]!.at,
                },
                { text: fragment, source, at },
              ]
            : [{ text: focus.card.title + ' 改至 ' + fragment, at, source }];
        if (options?.reserveAI && !options.reserveAI()) {
          await send('今日 AI 額度已用完，台北時間午夜重置。');
          return;
        }
        const answer = await parse(context, candidates);
        cards = answer ? (Array.isArray(answer) ? answer : [answer]) : [];
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const reason = ['日期與星期不符', '日期不存在', '時間格式錯誤', '無法識別日期'].includes(
        message,
      )
        ? message + '，請核對公告的日期與時間。'
        : error instanceof Error &&
            ('status' in error ||
              error.name.includes('Timeout') ||
              error.name.includes('Connection'))
          ? '分析服務暫時無法使用，請稍後重試或檢查 API 設定。'
          : '未能解析內容，請分段傳送或補上完整日期。';
      await send(reason + '原提醒不受影響。');
      return;
    }
    if (!cards.length) {
      save(mid);
      await send(invalid);
      return;
    }
    if (cards.length > 10 || (focus && cards.length !== 1)) {
      await send('請分次傳送，每次最多十件，改期或補充請一次指定一件。');
      return;
    }
    const targetIds = cards.map((c) => focus?.id ?? c.target).filter((id) => id && id > 0);
    if (new Set(targetIds).size !== targetIds.length) {
      await send('有多則變更指向同一件事，請分次傳送。' + specify);
      return;
    }
    const warnings: string[] = [];
    const current = extra.active();
    const drafts = store.atomic(() => {
      save(mid);
      const created: Task[] = [];
      for (const c of cards) {
        let target = focus?.id ?? c.target;
        if (!target && current.some((t) => t.card.title === c.title && extra.oldDate(t, c)))
          target = -1;
        if (
          target === -1 ||
          (!target && !focus && /改到|改至|延期|延至|改期/.test(text) && current.length)
        ) {
          c.target = undefined;
          c.unlinked = true;
          created.push(store.draft(c, inputs));
          continue;
        }
        if (target && !filling && !candidates.some((x) => x.id === target)) {
          warnings.push(specify);
          continue;
        }
        const prior = target ? store.get(target) : undefined;
        if (target && (!prior || (!confirmed.includes(prior.state) && prior.state !== 'draft'))) {
          warnings.push(stale);
          continue;
        }
        if (
          (dayOnly(c) && c.partialDate! < stamp(now()).slice(0, 10)) ||
          (!c.missing && !c.dates.length) ||
          c.dates.some((d) => !Number.isFinite(d) || d <= now())
        ) {
          warnings.push(c.title + '｜' + invalid);
          continue;
        }
        if (prior) {
          if (dayOnly(c) && dayOnly(c) === dayOnly(prior.card) && prior.state !== 'draft') {
            warnings.push('期限未變，保留原提醒。');
            continue;
          }
          merge(c, prior);
          c.repeated = extra.oldDate(prior, c);
          if (!c.missing && !c.dates.length) {
            warnings.push('「' + c.title + '」已採用此期限，保留原提醒。');
            continue;
          }
        }
        created.push(store.draft(c, inputs, prior));
      }
      return created;
    });
    if (drafts.length > 1)
      await send(
        '整理出 ' +
          drafts.length +
          ' 件待辦，請逐項確認。\n' +
          drafts.map((t) => '#' + t.id + ' ' + t.card.title).join('\n'),
      );
    for (const t of drafts) await preview(t);
    for (const msg of warnings) await send(msg);
    return { ids: drafts.map((t) => t.id), warnings };
  }
  if (options)
    installInputs(router, db, chat, options, async (...args) => {
      await submit(...args);
    });
  router.use(async (ctx, next) => {
    if (
      String(ctx.chat?.id) === chat &&
      String(ctx.from?.id) === chat &&
      ctx.chat?.type === 'private'
    )
      await next();
    else if (ctx.callbackQuery) await ctx.answerCallbackQuery('無操作權限');
  });
  router.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim(),
      mid = ctx.message.message_id;
    if (Number(inbox()?.last) >= mid) return;
    if (/^\/web(?:@\w+)?$/i.test(text)) {
      const url = options?.webLink?.();
      if (!url) {
        await send('網頁服務目前未開放，請用 /list 查看待辦。');
        return;
      }
      const note = '個人連結有效 1 小時，重新輸入 /web 會讓舊連結失效。請勿分享。';
      const remote = url.startsWith('https://');
      await ctx.reply(
        remote ? note : note + '\n僅限執行拾訊的電腦使用，請複製到該電腦的瀏覽器開啟。\n' + url,
        {
          protect_content: remote,
          link_preview_options: { is_disabled: true },
          reply_markup: remote ? new InlineKeyboard().url('開啟個人空間', url) : undefined,
        },
      );
      return;
    }
    if (text === '/reset') {
      save(mid);
      db.prepare("UPDATE tasks SET state='cancelled' WHERE chat=? AND state='draft'").run(chat);
      await send('已清除未確認內容，已建立的提醒不受影響。');
      return;
    }
    if (text === '/ics') {
      await ctx.replyWithDocument(new InputFile(Buffer.from(extra.calendar()), 'pickup.ics'));
      return;
    }
    if (text === '/status' || text.startsWith('/daily')) {
      if (text.startsWith('/daily ')) {
        try {
          extra.daily(text === '/daily off' ? '' : text.slice(7));
        } catch {
          await send('使用 /daily 08:00 或 /daily off');
          return;
        }
      }
      const h = extra.health();
      await send(
        '排程 ' +
          (h.ok ? '正常' : '待檢查') +
          ' ' +
          h.last +
          ' ' +
          h.error +
          '\n每日摘要 ' +
          (h.clock || '關閉') +
          ' · /daily 08:00 或 /daily off\n匯出 /ics · 復原 /undo 編號',
      );
      return;
    }
    if (/^\/link \d+ \d+$|^\/undo \d+$/.test(text)) {
      await action(text.slice(1).replaceAll(' ', ':'));
      return;
    }
    const range = period(text, now());
    if (range) {
      await list(range.name, range.start, range.end);
      return;
    }
    if (!text || (text.startsWith('/') && !/^\/(move|fill)\s+#?\d+\s+\S/.test(text))) {
      const welcome = /^\/start(?:@\w+)?(?:\s|$)/i.test(text) ? '你的個人待辦清單已就緒。\n\n' : '';
      await send(welcome + help + (demo ? '\n目前為展示模式，預設 ' + demo + ' 秒提醒。' : ''));
      return;
    }
    const origin = ctx.message.forward_origin;
    await submit(
      text,
      (origin?.date ?? ctx.message.date) * 1000,
      origin ? '轉傳訊息' : '私訊',
      mid,
    );
  });
  router.on('callback_query:data', async (ctx) => {
    await ctx.answerCallbackQuery().catch(() => {});
    await action(ctx.callbackQuery.data, () => ctx.editMessageReplyMarkup().catch(() => {}));
  });
  async function action(data: string, clear: () => Promise<unknown> = async () => {}) {
    const select = /^(link|undo):(\d+)(?::(\d+))?$/.exec(data);
    if (select) {
      try {
        const t =
          select[1] === 'link'
            ? extra.link(Number(select[2]), Number(select[3]))
            : extra.undo(Number(select[2]));
        await clear();
        await preview(t);
      } catch (e) {
        await send(e instanceof WebTaskError ? e.message : '操作未完成，請查看 /list');
      }
      return;
    }
    const page = /^page:([^:]+):(\d+)$/.exec(data);
    if (page) {
      const range = period(page[1] + '待辦', now());
      if (range) await list(range.name, range.start, range.end, Number(page[2]));
      return;
    }
    const m =
      /^(0|1|cancel|done|source|remove|erase|keep|adjust|clock|lead|later):(\d+)(?::(\d+))?$/.exec(
        data,
      );
    if (!m) return;
    const op = m[1],
      id = Number(m[2]),
      arg = Number(m[3]),
      t = store.get(id);
    if (!t || (t.state !== 'draft' && !confirmed.includes(t.state))) {
      await send(stale);
      return;
    }
    const c = t.card,
      n = now(),
      draft = t.state === 'draft';

    if (op === 'source') {
      for (const item of t.originals) {
        const chars = Array.from(item.text);
        for (let i = 0; i < chars.length; i += 1850) {
          await send(
            '原文 #' +
              id +
              '｜' +
              (item.source ?? '私訊') +
              ' · ' +
              stamp(item.at) +
              '\n' +
              chars.slice(i, i + 1850).join(''),
          );
        }
      }
      return;
    }
    const date = dayOnly(c);
    if (op === 'adjust' && date) {
      const keys = new InlineKeyboard();
      for (const h of [9, 12, 18, 20]) {
        const clock = String(h).padStart(2, '0') + ':00';
        keys.text('當天 ' + clock, 'clock:' + id + ':' + h).row();
      }
      await send(
        '只修改 ' + date + ' 的提醒時間。補截止時刻可傳 /fill ' + id + ' 18:00',
        keys.text('不變更', 'keep:' + id),
      );
      return;
    }
    if (op === 'adjust') {
      const keys = new InlineKeyboard();
      for (const [v, label] of presets) keys.text(label, 'lead:' + id + ':' + v).row();
      await send(
        '「' + c.title + '」要何時提醒？' + (draft ? '選完仍需確認期限。' : '選取後將重新排程。'),
        keys.text('不變更', 'keep:' + id),
      );
      return;
    }
    if (op === 'keep') {
      await clear();
      await send('已保留目前設定。');
      return;
    }
    if (
      (op === 'lead' && !date && presets.has(arg)) ||
      (op === 'clock' && date && [9, 12, 18, 20].includes(arg))
    ) {
      const alarm = date ? dateMs(date + ' 00:00') + arg * 3600000 : t.due - arg * 60000;
      if (date || !draft ? alarm <= n : !c.dates.some((d) => d - arg * 60000 > n)) {
        await send('這個提醒時間已過，請選別的時間。');
        return;
      }
      c.leadMinutes = date ? undefined : arg;
      c.reminderAt = date ? alarm : undefined;
      if (draft) {
        // Retire the old confirmation buttons when its displayed reminder changes.
        const next = store.atomic(() => store.draft(c, [], t));
        await clear();
        await preview(next);
        return;
      }
      db.prepare(
        "UPDATE tasks SET card=?,state='active',sent=NULL,attempts=0,alarm=? WHERE id=? AND chat=?",
      ).run(JSON.stringify(c), alarm, id, chat);
      await clear();
      await send('已調整「' + c.title + '」提醒時間為 ' + stamp(alarm), controls(store.get(id)!));
      return;
    }
    if (op === 'later' && t.state === 'sent' && arg === t.sent) {
      const alarm = n + 600000;
      db.prepare(
        "UPDATE tasks SET state='active',sent=NULL,attempts=0,alarm=? WHERE id=? AND chat=?",
      ).run(alarm, id, chat);
      await clear();
      await send(
        '將於 ' + withSeconds(alarm) + ' 再提醒一次，截止時間不變。',
        controls(store.get(id)!),
      );
      return;
    }
    if (op === 'remove' && !draft) {
      await send(
        '確定移除「' + c.title + '」並停止提醒？本機仍保留歷史紀錄。',
        new InlineKeyboard().text('確定移除', 'erase:' + id).text('保留任務', 'keep:' + id),
      );
      return;
    }
    if (((op === 'done' || op === 'erase') && !draft) || (op === 'cancel' && draft)) {
      store.atomic(() =>
        store.close(t, op === 'done' ? 'done' : op === 'erase' ? 'removed' : 'cancelled'),
      );
      await clear();
      await send(
        op === 'done'
          ? '已標記完成「' + c.title + '」，這項任務之後不會再通知你。'
          : op === 'erase'
            ? '已移除「' + c.title + '」並停止提醒。'
            : c.target
              ? '已保留原期限。'
              : '已取消建立，未排提醒。',
        op === 'done' ? new InlineKeyboard().text('復原完成', 'undo:' + id) : undefined,
      );
      return;
    }
    if (c.unlinked) {
      await preview(t);
      return;
    }
    if (!draft || (op !== '0' && op !== '1')) {
      await send(stale);
      return;
    }
    const due = date && op === '0' ? dateMs(date + ' 00:00') : c.dates[Number(op)];
    if (!due || (date ? due + 86400000 <= n : due <= n)) {
      await send('該期限已過或不完整，請重新選擇。');
      return;
    }
    const alarm = alarmFor(c, due, n, demo);
    if (!(alarm > n && alarm <= (date ? due + 86400000 - 1 : due))) {
      await send('提醒時間已過或晚於截止時間。請用「調整提醒」重新設定。');
      return;
    }
    if (!store.activate(t, due, alarm)) {
      await send(stale);
      return;
    }
    await clear();
    await notifyActive(store.get(t.id)!);
  }
  async function notifyActive(t: Task) {
    const { id, card: c, due, alarm } = t,
      date = dayOnly(c);
    const conflict = date
      ? undefined
      : db
          .prepare(
            "SELECT id FROM tasks WHERE chat=? AND state IN ('active','sent','unknown') AND due=? AND id<>? AND json_extract(card,'$.missing') IS NULL LIMIT 1",
          )
          .get(chat, due, id);
    const accelerated = demo && c.leadMinutes === undefined && c.reminderAt === undefined;
    await send(
      [
        (c.target ? '已更新提醒' : '已建立提醒') + '！ #' + id,
        '【任務卡片】' + c.title,
        '截止 ' + deadline(c, due),
        (accelerated ? '展示模式 ' : '') + '提醒 ' + withSeconds(alarm),
        '來源 ' +
          [...new Set([...t.originals.map((i) => i.source), ...c.sources].filter(Boolean))].join(
            '、',
          ),
        date ? '補截止時間可用 /fill ' + id + ' 18:00' : '',
        '備註 ' + c.notes,
        conflict ? '另有 #' + conflict.id + ' 同時截止，請確認時間安排。' : '',
        '到時間會提醒你一次，按「已完成」就不會再通知。',
      ]
        .filter(Boolean)
        .join('\n'),
      controls(store.get(id)!),
    );
  }
  return Object.assign(tick, {
    submit,
    action,
    demo,
    extra,
    ...webTasks(store, now, demo, preview, send, notifyActive),
  });
  async function tick() {
    void extra.pulse().catch(() => extra.failed());
    const rows = db
      .prepare("SELECT * FROM tasks WHERE chat=? AND state='active' AND alarm<=?")
      .all(chat, now())
      .map(decode);
    for (const t of rows) {
      // Re-check after each await. Another task in the batch could have been rescheduled.
      const sent = now();
      if (
        !db
          .prepare("UPDATE tasks SET state='sending' WHERE id=? AND state='active' AND alarm=?")
          .run(t.id, t.alarm).changes
      )
        continue;
      try {
        await send(
          '提醒你「' +
            t.card.title +
            '」\n截止時間 ' +
            deadline(t.card, t.due) +
            '\n已經處理好了嗎？',
          controls({ ...t, state: 'sent', sent }),
        );
      } catch (e) {
        extra.failed();
        const err = e as { error_code?: number; parameters?: { retry_after?: number } };
        const retry = err.error_code === 429 && t.attempts < 3;
        db.prepare('UPDATE tasks SET state=?,alarm=?,attempts=attempts+1 WHERE id=?').run(
          retry ? 'active' : 'unknown',
          now() + 1000 * (err.parameters?.retry_after ?? 30),
          t.id,
        );
        console.error('提醒發送異常', t.id, retry ? '稍後重試' : '請確認送達狀態');
        continue;
      }
      db.prepare("UPDATE tasks SET state='sent',sent=? WHERE id=?").run(sent, t.id);
    }
  }
}
