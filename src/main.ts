import { writer } from './ai/brief.js';
import { createDashboard } from './web/dashboard.js';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { isSea } from 'node:sea';
import { loadDotenvOnce, loadOpenAIConfig, loadTelegramConfig } from './config.js';
import { createOpenAIClient } from './ai/openai.js';
import { createTelegramBot } from './bot/telegram.js';
import { extractTasks, localTask } from './ai/extract.js';
import { install, help, publishCommands } from './bot/pickup.js';
import { registerUsers } from './bot/users.js';
import { appRoot } from './runtime.js';

function openBrowser(url: string) {
  if (process.argv.includes('--no-open') || process.env.PICKUP_OPEN_BROWSER === '0') return;
  if (process.platform === 'win32')
    spawn('cmd', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
}

async function main() {
  if (isSea()) process.chdir(appRoot());
  loadDotenvOnce();
  const webOnly = process.argv.includes('--web-only');
  // Local backup build: keep web and AI available, but do not poll Telegram unless explicitly enabled.
  const backup = process.env.PICKUP_LOCAL_BACKUP === '1';
  if (backup && process.env.TELEGRAM_BOT_TOKEN?.trim())
    console.log(
      '本機備援模式：已停用 Telegram 輪詢；如需啟用請在程式旁 .env 設定 PICKUP_LOCAL_BACKUP=0。',
    );
  const telegram =
    !webOnly && !backup && process.env.TELEGRAM_BOT_TOKEN?.trim()
      ? loadTelegramConfig()
      : undefined;
  const openai = !webOnly && process.env.OPENAI_API_KEY?.trim() ? loadOpenAIConfig() : undefined;
  // noconfig mounts imported projects at /app and supplies PORT.
  const publicUrl = backup ? undefined : process.env.PUBLIC_URL?.trim();
  const noconfig =
    !backup &&
    (process.env.PICKUP_NOCONFIG === '1' ||
      (process.env.PICKUP_NOCONFIG !== '0' && !!process.env.PORT && process.cwd() === '/app'));
  const directory = noconfig ? '.data' : 'data';
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(directory + '/pickup.sqlite');
  const client = openai && createOpenAIClient(openai);
  const parse: Parameters<typeof install>[3] =
    client && openai
      ? (inputs, candidates) => extractTasks(client, openai.model, inputs, candidates)
      : localTask;
  const demo = Number(process.env.DEMO_SECONDS || 0);
  if (!Number.isInteger(demo) || demo < 0 || demo > 86400) throw Error('Invalid DEMO_SECONDS');
  const botId = telegram?.botToken.split(':')[0] ?? 'web';
  const admin = process.env.TELEGRAM_ADMIN_ID?.trim() || telegram?.chatId;
  const bot = telegram && createTelegramBot(telegram.botToken, { apiRoot: telegram.apiRoot });
  bot?.hears(/^\/help(?:@(\w+))?(?:\s.*)?$/i, async (ctx, next) => {
    if (ctx.match[1] && ctx.match[1].toLowerCase() !== ctx.me.username?.toLowerCase())
      return next();
    await ctx.reply(help);
  });
  const notifyChat = telegram && process.env.PICKUP_NOTIFY_CHAT_ID?.trim();
  if (notifyChat && !/^[1-9]\d*$/.test(notifyChat)) throw Error('Invalid PICKUP_NOTIFY_CHAT_ID');
  const linked = !webOnly && !backup && process.env.PICKUP_LINK_TELEGRAM === '1';
  if (linked && (notifyChat || !telegram || !admin || !/^[1-9]\d*$/.test(admin)))
    throw Error('Invalid PICKUP_LINK_TELEGRAM');
  const webEnabled = webOnly || process.env.PICKUP_WEB !== '0';
  if (!webEnabled && !telegram) throw Error('沒有啟用任何介面');
  const accessKey = process.env.PICKUP_WEB_KEY?.trim();
  if (webEnabled && accessKey && !/^[A-Za-z0-9_-]{32,128}$/.test(accessKey))
    throw Error('無效的 PICKUP_WEB_KEY');
  let master = Buffer.alloc(0) as Buffer;
  if (webEnabled) {
    const path = directory + '/accounts.key';
    if (!existsSync(path)) writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' });
    master = readFileSync(path);
  }
  const web = webEnabled
    ? createDashboard(
        db,
        botId,
        client && openai && process.env.PICKUP_AI_BRIEF !== '0'
          ? writer(client, openai.model)
          : undefined,
        process.env.PICKUP_WEB_TRANSCRIBE === '1' ? client : undefined,
        publicUrl,
        Number(process.env.PORT || 3000),
        {
          noconfig,
          accessKey,
          ai: !!client,
          accounts: {
            master,
            bot,
            apiRoot: telegram?.apiRoot,
            client,
            model: openai?.model,
            demo,
            offline: webOnly,
            max: Number(process.env.MAX_USERS || 50),
            limit: Number(process.env.DAILY_AI_LIMIT || 20),
            voice: process.env.PICKUP_WEB_TRANSCRIBE === '1',
            brief: process.env.PICKUP_AI_BRIEF !== '0',
          },
          onListen: isSea() ? openBrowser : undefined,
        },
      )
    : undefined;
  let personal: ReturnType<typeof install> | undefined;
  if (web && !linked) {
    db.exec('CREATE TABLE IF NOT EXISTS web_usage(day INTEGER PRIMARY KEY, used INTEGER)');
    const limit = Number(process.env.DAILY_AI_LIMIT || 20);
    if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid DAILY_AI_LIMIT');
    const reserve = db.prepare(
      'INSERT INTO web_usage VALUES (?,1) ON CONFLICT(day) DO UPDATE SET used=used+1 WHERE used<?',
    );
    const reserveAI = () =>
      reserve.run(Math.floor((Date.now() + 28800000) / 86400000), limit).changes === 1;
    personal = install(undefined, db, 'web', parse, demo, Date.now, undefined, undefined, {
      reserveAI: client ? reserveAI : undefined,
      notify:
        bot && notifyChat
          ? (text) =>
              bot.api.sendMessage(notifyChat, text, { link_preview_options: { is_disabled: true } })
          : undefined,
    });
    web.add('web', personal, true, reserveAI);
  }
  let telegramTick: (() => Promise<void>) | undefined;
  if (telegram && bot) {
    telegramTick = registerUsers(
      bot,
      db,
      {
        botId: telegram.botToken.split(':')[0]!,
        legacyChat: telegram.chatId,
        admin: process.env.TELEGRAM_ADMIN_ID,
        maxUsers: Number(process.env.MAX_USERS || 50),
        dailyLimit: Number(process.env.DAILY_AI_LIMIT || 20),
      },
      (chat, router, isAdmin, reserveAI) => {
        let link: (() => string | undefined) | undefined;
        const app = install(bot, db, chat, parse, demo, Date.now, router, {
          client,
          botToken: telegram.botToken,
          apiRoot: telegram.apiRoot,
          groupId: isAdmin ? process.env.PICKUP_GROUP_ID : undefined,
          reserveAI: client ? reserveAI : undefined,
          webLink: () => link?.(),
        });
        link = web?.add(chat, app, linked && isAdmin, reserveAI);
        return app;
      },
    );
    bot.catch(async ({ ctx }) => {
      console.error('處理更新失敗', ctx.update.update_id);
      if (ctx.chat?.type === 'private' && ctx.from?.id === ctx.chat.id)
        await ctx
          .reply('處理異常，請用 /list 確認已建立的任務，或 /reset 後重試。')
          .catch(() => {});
    });
  }
  function schedule(tick: () => Promise<void>) {
    let busy = false;
    return setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        await tick();
      } catch {
        console.error('排程檢查失敗');
      } finally {
        busy = false;
      }
    }, 1000);
  }
  const personalTimer = personal && schedule(personal);
  const telegramTimer = telegramTick && schedule(telegramTick);
  function stop() {
    clearInterval(personalTimer);
    clearInterval(telegramTimer);
    web?.close();
    if (bot?.isRunning()) void bot.stop();
  }
  web?.server.once('error', stop);
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, stop);
  if (!bot) return;
  try {
    await bot.start({
      allowed_updates: ['message', 'callback_query'],
      onStart: (info) => {
        void publishCommands(bot).catch(() =>
          console.error('Telegram 指令選單設定失敗，仍可輸入 /help。'),
        );
        const mode = demo ? '展示模式，預設 ' + demo + ' 秒' : '正式模式，台北時間';
        console.log(
          '拾訊已啟動 · @' + info.username + ' · ' + mode + ' · ' + (openai?.model ?? '本機解析'),
        );
      },
    });
  } catch {
    console.error('Telegram 連線失敗，請檢查 Bot 設定。');
    if (!web) {
      stop();
      process.exitCode = 1;
    }
  }
}
main().catch(() => {
  console.error('拾訊啟動失敗，請檢查 .env 設定及 data 權限。');
  process.exitCode = 1;
});
