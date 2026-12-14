import type { DatabaseSync } from 'node:sqlite';
import { Composer, type Bot, type Context } from 'grammy';

type Settings = {
  botId: string;
  legacyChat?: string;
  admin?: string;
  maxUsers: number;
  dailyLimit: number;
};
type Tick = () => Promise<void>;

export function registerUsers(
  bot: Bot,
  db: DatabaseSync,
  settings: Settings,
  install: (
    chat: string,
    router: Composer<Context>,
    isAdmin: boolean,
    reserveAI: () => boolean,
  ) => Tick,
) {
  const { botId, legacyChat, maxUsers, dailyLimit } = settings;
  if (![maxUsers, dailyLimit].every((n) => Number.isSafeInteger(n) && n > 0))
    throw Error('MAX_USERS 和 DAILY_AI_LIMIT 必須是正整數');
  db.exec(`CREATE TABLE IF NOT EXISTS users(
    bot TEXT NOT NULL, chat TEXT NOT NULL, day INTEGER, used INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(bot,chat))`);
  const add = db.prepare('INSERT OR IGNORE INTO users(bot,chat) VALUES(?,?)');
  const hasOwners = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='owners'")
    .get();
  const owner = hasOwners
    ? db.prepare('SELECT chat FROM owners WHERE bot=?').get(botId)?.chat
    : undefined;
  const legacy =
    legacyChat && /^[1-9]\d*$/.test(legacyChat) && legacyChat !== botId
      ? legacyChat
      : String(owner ?? '');
  const admin = settings.admin?.trim() || legacy;
  if (admin && (!/^[1-9]\d*$/.test(admin) || admin === botId))
    throw Error('TELEGRAM_ADMIN_ID 必須是個人 ID');
  if (legacy) add.run(botId, legacy);
  if (admin) add.run(botId, admin);

  const reserve = db.prepare(`UPDATE users SET day=?, used=CASE WHEN day=? THEN used+1 ELSE 1 END
    WHERE bot=? AND chat=? AND (day IS NOT ? OR used<?)`);
  const sessions = new Map<string, { router: Composer<Context>; tick: Tick }>();
  function activate(chat: string) {
    const router = new Composer<Context>();
    const tick = install(chat, router, chat === admin, () => {
      const day = Math.floor((Date.now() + 8 * 3600000) / 86400000);
      return reserve.run(day, day, botId, chat, day, dailyLimit).changes === 1;
    });
    const session = { router, tick };
    sessions.set(chat, session);
    return session;
  }
  for (const row of db.prepare('SELECT chat FROM users WHERE bot=?').all(botId))
    activate(String(row.chat));

  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== 'private') {
      if (admin && ctx.message && (ctx.chat?.type === 'group' || ctx.chat?.type === 'supergroup'))
        await sessions.get(admin)?.router.middleware()(ctx, next);
      return;
    }
    if (ctx.from?.is_bot || ctx.from?.id !== ctx.chat.id) return;
    const chat = String(ctx.chat.id);
    let session = sessions.get(chat);
    if (!session) {
      const command = ctx.message?.text?.trim().split(/\s+/)[0]?.toLowerCase();
      if (
        command !== '/start' &&
        (!ctx.me.username || command !== '/start@' + ctx.me.username.toLowerCase())
      ) {
        const hint = '請先私訊 /start 建立個人待辦清單。';
        if (ctx.callbackQuery) await ctx.answerCallbackQuery(hint);
        else await ctx.reply(hint);
        return;
      }
      if (sessions.size >= maxUsers) {
        await ctx.reply('目前註冊人數已滿。');
        return;
      }
      add.run(botId, chat);
      session = activate(chat);
    }
    await session.router.middleware()(ctx, next);
  });

  return async () => {
    for (const { tick } of sessions.values()) {
      try {
        await tick();
      } catch {
        console.error('使用者排程檢查失敗');
      }
    }
  };
}
