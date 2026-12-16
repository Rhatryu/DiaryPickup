import { accounts, type Account, type AccountOptions } from './accounts.js';
import { evidence } from '../tasks/extras.js';
import { recognizeImage, maxImage } from '../ai/ocr.js';
import { makeBrief, type Generate } from '../ai/brief.js';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { decode } from '../tasks/store.js';
import { TaskError } from '../tasks/actions.js';
import type OpenAI from 'openai';
import { maxAudioBytes, speechModel, transcribeAudio } from '../bot/inputs.js';
import { dateMs, stamp } from '../tasks/time.js';
import { deadline, dayOnly, alarmFor } from '../tasks/schedule.js';
import { fromWeb, type install } from '../bot/pickup.js';

export function overview(db: DatabaseSync, chat: string, scope: string, now: number, demo = 0) {
  const tasks = db
    .prepare(
      "SELECT * FROM tasks WHERE chat=? AND state IN ('active','sending','sent','unknown','draft','done') ORDER BY due,id",
    )
    .all(chat)
    .map(decode);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const items = tasks.map((t) => {
    const c = t.card;
    const old = t.state === 'draft' && c.target ? byId.get(c.target) : undefined;
    const day = dayOnly(c);
    const choices = day ? [dateMs(day + ' 00:00')] : c.dates;
    return {
      unlinked: c.unlinked,
      repeated: c.repeated,
      evidence: evidence(t),
      fixed: c.reminderAt !== undefined,
      lead: c.leadMinutes,
      oldAlarm: old?.alarm ? stamp(old.alarm) : undefined,
      moved: !!c.target && !c.reopen,
      id: t.id,
      title: c.title,
      notes: c.notes,
      category: c.category || '其他',
      state: t.state,
      sentAt: t.sent || undefined,
      due: t.due ? deadline(c, t.due) : '',
      alarm: t.state === 'active' ? stamp(t.alarm) : '',
      options:
        t.state !== 'draft'
          ? []
          : c.missing === 'time' && c.partialDate && c.sources.length === 1
            ? [c.partialDate]
            : c.dates.map(stamp),
      timing: c.reminderAt
        ? '指定提醒 ' + stamp(c.reminderAt)
        : c.leadMinutes !== undefined && !c.missing
          ? '提前 ' + c.leadMinutes + ' 分鐘'
          : dayOnly(c)
            ? '預設當天 09:00，若已過則一分鐘內提醒'
            : '預設提前一小時，時間不足時準時提醒',
      before: old?.due && !c.reopen ? deadline(old.card, old.due) : undefined,
      optionSources: c.sources,
      partialTime: c.partialTime,
      partialDate: c.partialDate,
      previousSource: old?.card.sources[old.card.dates.indexOf(old.due)] ?? old?.card.sources[0],
      previews:
        t.state === 'draft'
          ? choices.map((due) => {
              const alarm = alarmFor(c, due, now, demo);
              if (alarm <= now || alarm > (day ? due + 86400000 - 1 : due)) return '';
              if (demo && c.reminderAt === undefined && (day || c.leadMinutes === undefined))
                return '展示模式，確認後 ' + demo + ' 秒內';
              if (day && c.reminderAt === undefined && alarm <= now + 60000)
                return '確認後一分鐘內';
              return stamp(alarm);
            })
          : [],
      source: c.sources.join('、'),
      originals: t.originals.map((i) => ({
        at: stamp(i.at),
        source: i.source || '私訊',
        text: i.text,
      })),
    };
  });
  const events = db
    .prepare(
      `SELECT e.*,t.card,p.due AS oldDue,p.card AS oldCard FROM task_events e
    JOIN tasks t ON t.id=e.task AND t.chat=e.chat
    LEFT JOIN tasks p ON p.id=e.prior AND p.chat=e.chat
    WHERE e.chat=? AND e.at>=? ORDER BY e.seq DESC LIMIT 40`,
    )
    .all(chat, now - 7 * 86400000)
    .map((e) => {
      const c = JSON.parse(String(e.card));
      const old = e.oldDue ? deadline(JSON.parse(String(e.oldCard)), Number(e.oldDue)) : '';
      const due = e.due
        ? deadline(c, Number(e.due))
        : c.partialDate || c.dates.map(stamp).join(' 或 ');
      const kind = String(e.kind);
      return {
        id: Number(e.task),
        title: c.title,
        kind,
        at: stamp(Number(e.at)),
        before:
          kind === 'alarm' && e.previous_alarm
            ? stamp(Number(e.previous_alarm))
            : ['moved', 'draft'].includes(kind)
              ? old
              : '',
        after: kind === 'alarm' && e.alarm ? stamp(Number(e.alarm)) : due,
      };
    });
  return {
    items,
    events,
    today: stamp(now).slice(0, 10),
    updated: stamp(now).slice(11),
    watch: !!db.prepare('SELECT 1 FROM input_watch WHERE scope=?').get(scope),
    reviews: db
      .prepare(
        "SELECT kind,body,CASE WHEN kind='image' THEN '圖片' ELSE source END AS source FROM input_reviews WHERE scope=? AND expires>? AND kind IN ('notice','voice','image')",
      )
      .all(scope, now),
  };
}

// Serve only the public UI assets. All data endpoints require the session token.
const assets = new Map<string, readonly [string, string]>([
  ['/', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ...['dashboard', 'review', 'media', 'sync'].map(
    (name) => ['/' + name + '.js', [name + '.js', 'text/javascript']] as const,
  ),
] as const);

type WebUser = {
  chat: string;
  scope: string;
  app: ReturnType<typeof install>;
  busy: boolean;
  account?: Account;
  brief: ReturnType<typeof makeBrief>;
  reserveAI?: () => boolean;
};

export function createDashboard(
  db: DatabaseSync,
  bot: string,
  generate?: Generate,
  voiceClient?: OpenAI,
  publicUrl?: string,
  port = 0,
  settings?: {
    noconfig?: boolean;
    accessKey?: string;
    ai: boolean;
    accounts?: AccountOptions;
    onListen?: (origin: string) => void;
  },
) {
  const external = publicUrl ? new URL(publicUrl) : undefined;
  if (external && (external.protocol !== 'https:' || external.href !== external.origin + '/'))
    throw Error('PUBLIC_URL 必須是 HTTPS 網站根網址');
  let origin = '';
  const automatic = settings?.noconfig && !external;
  if (automatic)
    db.exec('CREATE TABLE IF NOT EXISTS web_site(chat TEXT PRIMARY KEY, origin TEXT NOT NULL)');
  // The detected domain is only for a plain website link, never a login token.
  function website(chat: string) {
    if (!automatic) return origin;
    return String(db.prepare('SELECT origin FROM web_site WHERE chat=?').get(chat)?.origin ?? '');
  }
  const members = settings?.accounts && accounts(db, { ...settings.accounts, website });
  const active = new Map<string, WebUser>();
  const sessions = new Map<string, { user: WebUser; expires: number }>();
  const localBrief = makeBrief();
  let owner: WebUser | undefined;
  function issue(user: WebUser, expires: number) {
    for (const [id, v] of sessions) if (v.expires <= Date.now()) sessions.delete(id);
    const token = randomBytes(24).toString('hex');
    sessions.set('Bearer ' + token, { user, expires });
    return token;
  }
  const server = createServer(async (req, res) => {
    const reply = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    const host = req.headers.host ?? '';
    // Keep the public origin request-local. Never use an incoming Host to build login links.
    const expected = automatic ? 'https://' + host : origin;
    const validHost = automatic
      ? /^[a-z0-9][a-z0-9-]*\.noconfig\.online$/i.test(host)
      : !!origin && host === new URL(origin).host;
    if (!validHost || (req.headers.origin && req.headers.origin !== expected))
      return reply(403, {});
    const asset = assets.get(req.url ?? '');
    if (asset && req.method === 'GET') {
      res.setHeader('Content-Type', asset[1] + '; charset=utf-8');
      try {
        res.end(readFileSync('web/' + asset[0]));
      } catch {
        reply(404, {});
      }
      return;
    }
    if (
      members &&
      req.method === 'POST' &&
      ['/register', '/signin', '/settings'].includes(req.url ?? '')
    ) {
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 4096) return reply(413, {});
          chunks.push(chunk);
        }
        const body = JSON.parse(Buffer.concat(chunks).toString());
        if (!body || typeof body !== 'object') return reply(400, {});
        if (req.url === '/settings') {
          const session = sessions.get(req.headers.authorization ?? '');
          if (!session?.user.account || session.expires <= Date.now()) return reply(403, {});
          if (session.user.busy) return reply(409, { error: '請等目前操作完成。' });
          return reply(200, session.user.account.change(body));
        }
        const account = await members.authenticate(req.url === '/register', body);
        const user = active.get(account.chat) ?? {
          chat: account.chat,
          app: account.app,
          scope: bot + ':' + account.chat,
          account,
          busy: false,
          brief: localBrief,
          reserveAI: account.reserveAI,
        };
        active.set(account.chat, user);
        return reply(200, { token: issue(user, Date.now() + 86400000) });
      } catch (e) {
        return reply(400, {
          error: e instanceof TaskError ? e.message : '無法完成操作，請稍後再試。',
        });
      }
    }
    if (req.url === '/login' && req.method === 'POST' && settings?.accessKey && owner) {
      const supplied = Buffer.from(req.headers.authorization ?? '');
      const expected = Buffer.from('Bearer ' + settings.accessKey);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
        return reply(403, {});
      for (const [id, entry] of sessions) if (entry.expires <= Date.now()) sessions.delete(id);
      return reply(200, { token: issue(owner, Date.now() + 86400000) });
    }
    if (req.url === '/logout' && req.method === 'POST') {
      sessions.delete(req.headers.authorization ?? '');
      return reply(200, { ok: true });
    }
    const session = sessions.get(req.headers.authorization ?? '');
    if (
      !session ||
      session.expires <= Date.now() ||
      !['/api', '/brief', '/transcribe', '/ocr'].includes(req.url ?? '')
    )
      return reply(403, {});
    const { app, chat, scope, account, reserveAI } = session.user;
    if (
      automatic &&
      account &&
      req.url === '/api' &&
      req.method === 'GET' &&
      website(chat) !== expected
    ) {
      db.prepare('INSERT OR REPLACE INTO web_site(chat,origin) VALUES(?,?)').run(chat, expected);
    }
    const brief = account?.brief ?? session.user.brief;
    const voiceAPI = account ? account.voice : voiceClient;
    if (req.url === '/ocr') {
      if (req.method !== 'POST') return reply(405, {});
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of req) {
          size += chunk.length;
          if (size > maxImage) return reply(413, { error: '圖片不可超過 10 MB。' });
          chunks.push(chunk);
        }
        return reply(200, { text: await recognizeImage(Buffer.concat(chunks)) });
      } catch {
        return reply(422, { error: '無法辨識圖片，請確認格式或稍後再試。' });
      }
    }
    if (req.url === '/transcribe') {
      if (!voiceAPI || req.method !== 'POST') return reply(404, {});
      if (session.user.busy) return reply(409, {});
      const mime = req.headers['content-type']?.split(';')[0] || '';
      const seconds = Number(req.headers['x-audio-seconds']);
      if (
        !['audio/webm', 'audio/mp4', 'audio/ogg'].includes(mime) ||
        !Number.isInteger(seconds) ||
        seconds < 1 ||
        seconds > 60
      )
        return reply(400, {});
      session.user.busy = true;
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > maxAudioBytes) return reply(413, {});
          chunks.push(chunk);
        }
        if (!size) return reply(400, {});
        if (reserveAI && !reserveAI()) return reply(429, { error: '今日 AI 額度已用完。' });
        const text = await transcribeAudio(
          voiceAPI,
          Buffer.concat(chunks),
          [mime.slice(6), mime],
          seconds,
        );
        return reply(200, { text });
      } catch {
        return reply(502, {});
      } finally {
        session.user.busy = false;
      }
    }
    if (req.method === 'GET' || (req.url === '/brief' && req.method === 'POST')) {
      const now = Date.now();
      try {
        const data = overview(db, chat, scope, now, app.demo);
        if (req.url === '/brief' && req.method === 'POST')
          return reply(200, await brief(data.items, now, data.events));
        const local = await localBrief(data.items, now, data.events);
        if (req.url === '/brief') return reply(200, local);
        const profile = account?.profile();
        const voice = voiceAPI
          ? { origin: new URL(voiceAPI.baseURL).origin, model: speechModel() }
          : undefined;
        return reply(200, {
          ...data,
          local,
          health: app.extra.health(),
          telegram: app.telegram,
          account: profile,
          forwarding: profile ? !!profile.destination : app.forwarding,
          extractionAI: account?.ai ?? settings?.ai ?? true,
          aiEnabled: account ? account.ai && settings?.accounts?.brief : !!generate,
          voice,
        });
      } catch {
        return reply(500, {});
      }
    }
    if (req.url !== '/api') return reply(404, {});
    if (req.method !== 'POST' || session.user.busy) return reply(409, {});
    session.user.busy = true;
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 18000) return reply(413, {});
        chunks.push(chunk);
      }
      const { text, action, edit, batch, link, undo, daily, calendar } = JSON.parse(
        Buffer.concat(chunks).toString(),
      );
      return await fromWeb(async () => {
        if (calendar === true) return reply(200, { ics: app.extra.calendar() });
        if (daily !== undefined) {
          if (!app.telegram) return reply(400, { error: '每日推播需要 Telegram。' });
          app.extra.daily(daily);
          return reply(200, { ok: true });
        }
        if (link || undo) {
          const t = link ? app.extra.link(link.id, link.target) : app.extra.undo(undo);
          return reply(200, { id: t.id });
        }
        if (edit !== undefined) return reply(200, await app.editDate(edit));
        if (batch !== undefined) return reply(200, await app.batch(batch));
        if (action === 'off') {
          db.prepare('DELETE FROM input_watch WHERE scope=?').run(scope);
          db.prepare("DELETE FROM input_reviews WHERE scope=? AND group_id<>''").run(scope);
        } else if (typeof action === 'string' && /^(0|1|done|cancel):\d+$/.test(action))
          await app.action(action);
        else if (typeof text === 'string' && text.trim() && text.length <= 4000)
          return reply(
            200,
            (await app.submit(text.trim(), Date.now(), '網頁')) ?? {
              ids: [],
              warnings: ['沒有新增草稿，請一次輸入一件事，例如「明天 18:00 交報告」。'],
            },
          );
        else return reply(400, {});
        reply(200, { ok: true });
      });
    } catch (e) {
      if (e instanceof TaskError) reply(409, { error: e.message });
      else reply(500, {});
    } finally {
      session.user.busy = false;
    }
  });

  server.unref();
  server.on('error', () => {
    origin = '';
    console.error('個人空間啟動失敗，請檢查 PORT 是否被占用');
    if (settings) process.exitCode = 1;
  });
  server.listen(port, settings?.noconfig ? '0.0.0.0' : '127.0.0.1', () => {
    const addr = server.address();
    if (addr && typeof addr !== 'string') {
      if (settings?.noconfig && !external) {
        console.log('拾訊已啟動，請開啟 noconfig 專案網址。連接埠 ' + addr.port);
        return;
      }
      origin = external?.origin ?? 'http://127.0.0.1:' + addr.port;
      if (settings) console.log('拾訊網頁 ' + origin);
      settings?.onListen?.(origin);
    }
  });

  function add(
    chat: string,
    app: ReturnType<typeof install>,
    admin = false,
    reserveAI?: () => boolean,
  ) {
    const brief = makeBrief(
      generate &&
        (async (input) => {
          if (reserveAI && !reserveAI()) throw Error('今日 AI 額度已用完');
          return generate(input);
        }),
    );
    const user = { chat, app, scope: bot + ':' + chat, busy: false, brief, reserveAI };
    if (settings && admin) owner = user;
    if (!settings && admin && !external) {
      const token = issue(user, Infinity);
      const print = () =>
        console.log('拾訊個人空間（僅本機，請勿分享網址） ' + origin + '/#' + token);
      if (origin) print();
      else server.once('listening', print);
    }
    let lastToken = '';
    return () => {
      if (!origin) return undefined;
      sessions.delete('Bearer ' + lastToken);
      lastToken = issue(user, Date.now() + 3600000);
      return origin + '/#' + lastToken;
    };
  }
  return {
    add,
    server,
    close() {
      members?.close();
      server.close();
      server.closeAllConnections();
    },
  };
}

export function dashboard(
  db: DatabaseSync,
  chat: string,
  bot: string,
  app: ReturnType<typeof install>,
  generate?: Generate,
  voiceClient?: OpenAI,
) {
  const web = createDashboard(db, bot, generate, voiceClient);
  web.add(chat, app, true);
  return web.close;
}
