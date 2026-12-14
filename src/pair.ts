import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { type Bot, Composer, type Context } from 'grammy';

export function pairIfNeeded(
  bot: Bot,
  db: DatabaseSync,
  botId: string,
  configured: string,
  activate: (chat: string, router: Composer<Context>) => void,
  show: (message: string) => void = console.log,
) {
  if (configured !== botId) {
    activate(configured, bot);
    return;
  }
  db.exec('CREATE TABLE IF NOT EXISTS owners(bot TEXT PRIMARY KEY,chat TEXT NOT NULL)');
  const existing = db.prepare('SELECT chat FROM owners WHERE bot=?').get(botId);
  if (existing) {
    show('已載入本機配對。');
    activate(String(existing.chat), bot);
    return;
  }
  const command = '/pair ' + randomBytes(12).toString('hex');
  show(
    'TELEGRAM_CHAT_ID 填成了 Bot ID。請從自己的 Telegram 私訊此 Bot 以下整行，請勿分享配對碼：\n' +
      command,
  );
  const router = new Composer<Context>();
  let paired = false;
  bot.use(async (ctx, next) => {
    if (paired) return next();
    if (
      ctx.chat?.type !== 'private' ||
      ctx.from?.id !== ctx.chat.id ||
      ctx.message?.text?.trim() !== command
    )
      return;
    const chat = String(ctx.chat.id);
    db.prepare('INSERT INTO owners VALUES(?,?)').run(botId, chat);
    activate(chat, router);
    paired = true;
    show('配對完成，已儲存於本機 SQLite。');
    await ctx.reply('拾訊配對完成！請重新傳第一段公告，或輸入 /start 查看說明。');
  });
  bot.use(router);
}
