import {
  randomBytes,
  scrypt,
  timingSafeEqual,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Bot } from 'grammy';
import type OpenAI from 'openai';
import { createOpenAIClient } from '../ai/openai.js';
import { localTask, extractTasks } from '../ai/extract.js';
import { makeBrief, writer } from '../ai/brief.js';
import { install } from '../bot/pickup.js';
import { TaskError } from '../tasks/actions.js';
import { DEFAULT_OPENAI_MODEL } from '../config.js';

export type AccountOptions = {
  bot?: Bot;
  client?: OpenAI;
  model?: string;
  master: Buffer;
  demo: number;
  max: number;
  limit: number;
  voice: boolean;
  brief: boolean;
  offline: boolean;
};
type Destination = { id: string; title: string; group: boolean };
type Invite = {
  chat: string;
  group: boolean;
  expires: number;
  pending?: Destination;
  confirm?: string;
};
const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      32,
      // Existing 16-byte salts identify the original 128 MiB password profile.
      salt.length === 16
        ? { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }
        : { N: 32768, r: 8, p: 5, maxmem: 48 * 1024 * 1024 },
      (error, result) => (error ? reject(error) : resolve(result)),
    ),
  );

export function accounts(db: DatabaseSync, options: AccountOptions) {
  const { bot, master, max, limit } = options;
  if (![max, limit].every((n) => Number.isSafeInteger(n) && n > 0) || master.length !== 32)
    throw Error('Invalid account configuration');
  db.exec(
    'CREATE TABLE IF NOT EXISTS web_accounts(chat TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt BLOB NOT NULL, hash BLOB NOT NULL, secret BLOB, day INTEGER, used INTEGER DEFAULT 0, bot TEXT, destination TEXT, label TEXT)',
  );
  const invites = new Map<string, Invite>();
  const users = new Map<string, ReturnType<typeof activate>>();
  const reserve = db.prepare(
    'UPDATE web_accounts SET used=CASE WHEN day=? THEN used+1 ELSE 1 END,day=? WHERE chat=? AND (day IS NOT ? OR used<?)',
  );
  const botId = () => (bot?.isInited() ? String(bot.botInfo.id) : '');
  function destination(chat: string): Destination | undefined {
    const row = db
      .prepare(
        'SELECT destination,label FROM web_accounts WHERE chat=? AND bot=? AND destination IS NOT NULL',
      )
      .get(chat, botId());
    if (row)
      return {
        id: String(row.destination),
        title: String(row.label),
        group: String(row.destination).startsWith('-'),
      };
  }
  function clear(chat: string) {
    for (const [code, v] of invites)
      if (v.chat === chat || v.expires <= Date.now()) invites.delete(code);
  }
  function current(chat: string) {
    return [...invites.values()].find((v) => v.chat === chat && v.expires > Date.now());
  }
  if (bot)
    bot.on('message:text', async (ctx, next) => {
      const text = ctx.message.text.trim();
      const match = /^\/(start|pickupoff)(?:@(\w+))?(?:\s+dp_([a-f0-9]{32}))?$/i.exec(text);
      if (!match || (match[2] && match[2].toLowerCase() !== ctx.me.username?.toLowerCase()))
        return next();
      const group = ctx.chat.type === 'group' || ctx.chat.type === 'supergroup';
      const off = match[1]!.toLowerCase() === 'pickupoff';
      if (!off && !match[3]) return next();
      if (ctx.from.is_bot || ctx.message.sender_chat || (!group && ctx.chat.id !== ctx.from.id))
        return;
      const code = match[3] ?? '';
      const invite = invites.get(code);
      if (
        !off &&
        (!invite || invite.group !== group || invite.expires <= Date.now() || invite.pending)
      ) {
        await ctx.reply('連結無效或已使用，請從網頁重新產生。');
        return;
      }
      if (group) {
        const admins = await ctx.getChatAdministrators().catch(() => []);
        if (!admins.some((a) => a.user.id === ctx.from.id)) {
          await ctx.reply('請由群組管理員以個人身分操作。');
          return;
        }
      }
      const id = String(ctx.chat.id);
      if (off) {
        db.prepare(
          'UPDATE web_accounts SET destination=NULL,label=NULL,bot=NULL WHERE bot=? AND destination=?',
        ).run(botId(), id);
        for (const [k, v] of invites) if (v.pending?.id === id) invites.delete(k);
        await ctx.reply('已停止此聊天室的所有拾訊網頁提醒。');
        return;
      }
      if (!invite || invites.get(code) !== invite || invite.pending || invite.expires <= Date.now())
        return;
      invite.pending = { id, title: group ? ctx.chat.title || id : ctx.from.first_name, group };
      invite.confirm = randomBytes(16).toString('hex');
      await ctx.reply(
        '請回拾訊網頁確認綁定。確認後此處會收到任務標題與期限。/pickupoff 可停止此處所有網頁提醒。',
      );
    });
  function activate(chat: string, name: string) {
    let client: OpenAI | undefined;
    let personal = false;
    let brief = makeBrief();
    function reserveAI() {
      if (!client || personal) return true;
      const day = Math.floor((Date.now() + 28800000) / 86400000);
      return reserve.run(day, day, chat, day, limit).changes === 1;
    }
    const model = () => (personal ? DEFAULT_OPENAI_MODEL : (options.model ?? DEFAULT_OPENAI_MODEL));
    function refresh() {
      const row = db.prepare('SELECT secret FROM web_accounts WHERE chat=?').get(chat)!;
      personal = !!row.secret;
      client = options.offline ? undefined : options.client;
      if (row.secret && !options.offline) {
        client = undefined;
        try {
          const bytes = Buffer.from(row.secret as Uint8Array);
          const cipher = createDecipheriv('aes-256-gcm', master, bytes.subarray(0, 12));
          cipher.setAAD(Buffer.from(chat));
          cipher.setAuthTag(bytes.subarray(12, 28));
          const apiKey = Buffer.concat([
            cipher.update(bytes.subarray(28)),
            cipher.final(),
          ]).toString();
          client = createOpenAIClient({ apiKey, baseURL: 'https://api.openai.com/v1' });
        } catch {
          /* Never charge the shared key if decryption failed. */
        }
      }
      const generate = client && options.brief ? writer(client, model()) : undefined;
      brief = makeBrief(
        generate &&
          (async (input) => {
            if (!reserveAI()) throw Error('quota');
            return generate(input);
          }),
      );
    }
    refresh();
    const app = install(
      undefined,
      db,
      chat,
      (inputs, candidates) =>
        client ? extractTasks(client, model(), inputs, candidates) : localTask(inputs),
      options.demo,
      Date.now,
      undefined,
      undefined,
      {
        reserveAI,
        notify: async (text) => {
          const target = destination(chat);
          if (bot && target)
            await bot.api.sendMessage(target.id, text, {
              link_preview_options: { is_disabled: true },
            });
        },
      },
    );
    function profile() {
      const invite = current(chat);
      return {
        name,
        personal,
        offline: options.offline,
        shared: !!options.client,
        bot: bot?.isInited() ? bot.botInfo.username : undefined,
        destination: destination(chat),
        pending: invite?.pending,
        confirm: invite?.confirm,
        keyError: personal && !client && !options.offline,
      };
    }
    function change(body: Record<string, unknown>) {
      if (body.action === 'key') {
        const key = body.key;
        if (
          typeof key !== 'string' ||
          (key !== '' && (!/^sk-[A-Za-z0-9_-]{12,500}$/.test(key) || options.offline))
        )
          throw new TaskError('請輸入有效格式的 OpenAI 金鑰。');
        let secret: Buffer | null = null;
        if (key) {
          const iv = randomBytes(12);
          const cipher = createCipheriv('aes-256-gcm', master, iv);
          cipher.setAAD(Buffer.from(chat));
          const encrypted = Buffer.concat([cipher.update(key), cipher.final()]);
          secret = Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
        }
        db.prepare('UPDATE web_accounts SET secret=? WHERE chat=?').run(secret, chat);
        refresh();
      } else if (body.action === 'unlink') {
        clear(chat);
        db.prepare('UPDATE web_accounts SET destination=NULL,label=NULL,bot=NULL WHERE chat=?').run(
          chat,
        );
      } else if (body.action === 'cancel') {
        clear(chat);
      } else if (body.action === 'invite' && bot?.isInited()) {
        clear(chat);
        const code = randomBytes(16).toString('hex');
        const group = body.group === true;
        invites.set(code, { chat, group, expires: Date.now() + 600000 });
        return {
          url:
            'https://t.me/' +
            bot.botInfo.username +
            '?' +
            (group ? 'startgroup' : 'start') +
            '=dp_' +
            code,
        };
      } else if (body.action === 'confirm' && bot?.isInited()) {
        const v = current(chat);
        if (!v?.pending || v.confirm !== body.confirm)
          throw new TaskError('綁定已失效，請重新操作。');
        db.prepare('UPDATE web_accounts SET bot=?,destination=?,label=? WHERE chat=?').run(
          botId(),
          v.pending.id,
          v.pending.title,
          chat,
        );
        clear(chat);
      } else throw new TaskError('目前無法使用此設定。');
      return { ok: true };
    }
    return {
      chat,
      app,
      profile,
      change,
      reserveAI,
      get brief() {
        return brief;
      },
      get ai() {
        return !!client;
      },
      get voice() {
        return options.voice ? client : undefined;
      },
    };
  }
  for (const row of db.prepare('SELECT chat,name FROM web_accounts').all())
    users.set(String(row.chat), activate(String(row.chat), String(row.name)));
  // Bound simultaneous scrypt allocations while classmates sign in together.
  let working = 0;
  const queue: Array<() => void> = [];
  const attempts = new Map<string, { until: number; count: number }>();
  let windowEnd = 0,
    total = 0;
  async function authenticate(register: boolean, body: Record<string, unknown>) {
    const name = typeof body.name === 'string' ? body.name.trim().toLowerCase() : '';
    const password = body.password;
    if (
      !/^[a-z0-9_\u3400-\u9fff]{3,24}$/.test(name) ||
      typeof password !== 'string' ||
      password.length < 10 ||
      password.length > 128
    )
      throw new TaskError('帳號限 3–24 個中英文字、數字或底線，密碼長度為 10–128 字元。');
    const now = Date.now();
    if (now >= windowEnd) {
      windowEnd = now + 60000;
      total = 0;
      for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
    }
    const attempt = attempts.get(name);
    if (
      queue.length >= 50 ||
      ++total > 60 ||
      (attempt && attempt.until > now && attempt.count >= 8)
    )
      throw new TaskError('嘗試次數過多，請稍後再試。');
    if (!attempt || attempt.until <= now) attempts.set(name, { until: now + 60000, count: 1 });
    else attempt.count++;
    if (working >= 2) await new Promise<void>((resolve) => queue.push(resolve));
    else working++;
    try {
      const row = db.prepare('SELECT chat,salt,hash FROM web_accounts WHERE name=?').get(name);
      const salt = row ? Buffer.from(row.salt as Uint8Array) : randomBytes(32);
      const hash = await derive(password, salt);
      if (register) {
        if (users.size >= max) throw new TaskError('目前註冊人數已滿。');
        const chat = 'web:' + randomBytes(16).toString('hex');
        if (
          !db
            .prepare('INSERT OR IGNORE INTO web_accounts(chat,name,salt,hash) VALUES(?,?,?,?)')
            .run(chat, name, salt, hash).changes
        )
          throw new TaskError('帳號已被使用。');
        users.set(chat, activate(chat, name));
        attempts.delete(name);
        return users.get(chat)!;
      }
      if (!row || !timingSafeEqual(hash, row.hash as Uint8Array))
        throw new TaskError('帳號或密碼不正確。');
      attempts.delete(name);
      return users.get(String(row.chat))!;
    } finally {
      const next = queue.shift();
      if (next) next();
      else working--;
    }
  }
  const running = new Set<string>();
  const timer = setInterval(() => {
    for (const user of users.values()) {
      if (running.has(user.chat)) continue;
      running.add(user.chat);
      void user
        .app()
        .catch(() => console.error('網頁提醒排程失敗'))
        .finally(() => running.delete(user.chat));
    }
  }, 1000);
  timer.unref();
  return { authenticate, close: () => clearInterval(timer) };
}
export type Account = Awaited<ReturnType<ReturnType<typeof accounts>['authenticate']>>;
