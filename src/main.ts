import { writer } from './ai/brief.js';
import { createDashboard } from './web/dashboard.js';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { loadAppConfig } from './config.js';
import { createOpenAIClient } from './ai/openai.js';
import { createTelegramBot } from './bot/telegram.js';
import { extractTasks } from './ai/extract.js';
import { install } from './bot/pickup.js';
import { registerUsers } from './bot/users.js';

async function main() {
  const { telegram, openai } = loadAppConfig();
  mkdirSync('data', { recursive: true });
  const db = new DatabaseSync('data/pickup.sqlite');
  const bot = createTelegramBot(telegram.botToken, { apiRoot: telegram.apiRoot });
  const client = createOpenAIClient(openai);
  const demo = Number(process.env.DEMO_SECONDS || 0);
  if (!Number.isInteger(demo) || demo < 0 || demo > 86400) throw Error('Invalid DEMO_SECONDS');
  const publicUrl = process.env.PUBLIC_URL?.trim();
  const web =
    process.env.PICKUP_WEB === '0'
      ? undefined
      : createDashboard(
          db,
          telegram.botToken.split(':')[0]!,
          process.env.PICKUP_AI_BRIEF === '0' ? undefined : writer(client, openai.model),
          process.env.PICKUP_WEB_TRANSCRIBE === '1' ? client : undefined,
          publicUrl,
          Number(process.env.PORT || (publicUrl ? 3000 : 0)),
        );
  const tick = registerUsers(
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
      const app = install(
        bot,
        db,
        chat,
        (inputs, candidates) => extractTasks(client, openai.model, inputs, candidates),
        demo,
        Date.now,
        router,
        {
          client,
          botToken: telegram.botToken,
          apiRoot: telegram.apiRoot,
          groupId: isAdmin ? process.env.PICKUP_GROUP_ID : undefined,
          reserveAI,
          webLink: () => link?.(),
        },
      );
      link = web?.add(chat, app, isAdmin, reserveAI);
      return app;
    },
  );
  bot.catch(async ({ ctx }) => {
    console.error('處理更新失敗', ctx.update.update_id);
    if (ctx.chat?.type === 'private' && ctx.from?.id === ctx.chat.id)
      await ctx.reply('處理異常，請用 /list 確認已建立的任務，或 /reset 後重試。').catch(() => {});
  });
  let busy = false;
  const timer = setInterval(async () => {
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
  for (const sig of ['SIGTERM', 'SIGINT'] as const)
    process.once(sig, () => {
      if (bot.isRunning()) void bot.stop();
    });
  try {
    await bot.start({
      allowed_updates: ['message', 'callback_query'],
      onStart: (info) => {
        const mode = demo ? '展示模式，預設 ' + demo + ' 秒' : '正式模式，台北時間';
        console.log('拾訊已啟動 · @' + info.username + ' · ' + mode + ' · ' + openai.model);
      },
    });
  } finally {
    clearInterval(timer);
    web?.close();
  }
}
main().catch(() => {
  console.error('拾訊啟動或輪詢失敗，請檢查 .env、網路與重複執行的 Bot。');
  process.exitCode = 1;
});
