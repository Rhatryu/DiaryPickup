import { recognizeImage, maxImage, type Region } from '../ai/ocr.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { InlineKeyboard, type Composer, type Context } from 'grammy';
import { toFile, type OpenAI } from 'openai';
import { formatCost } from '../ai/cost.js';

type Options = {
  client?: OpenAI;
  privateId?: () => string | undefined;
  botToken: string;
  apiRoot: string;
  groupId?: string;
  webLink?: () => string | undefined;
  reserveAI?: () => boolean;
};
type Submit = (text: string, at: number, source: string) => Promise<void>;
export const maxAudioBytes = 5 * 1024 * 1024;
const maxReviewLength = 3600;
const reviewLifetime = 24 * 60 * 60 * 1000;

// Do the first pass locally. Only text explicitly accepted in the private chat goes to the model.

function looksLikeNotice(text: string) {
  const task =
    /繳交|上傳|交作業|交報告|截止|期限|開會|作業|報告|簡報|問卷|會議|報名|考試|改期|改到|延至|延期|提醒|討論|集合|due\b|deadline\b|meeting\b/i;
  const time =
    /\d{1,2}[月./:-]\d{1,2}|\d{1,2}\s*[點時日號]|今天|今晚|明天|後天|明早|明晚|今早|(?:週|周|禮拜|星期)[一二三四五六日天]|下週|本週|月底|tomorrow|today/i;
  return task.test(text) && time.test(text);
}

async function downloadMedia(ctx: Context, options: Options, limit: number, fileId?: string) {
  const file = fileId ? await ctx.api.getFile(fileId) : await ctx.getFile();
  if (!file.file_path || (file.file_size ?? 0) > limit) throw Error('Voice file unavailable');
  const endpoint =
    options.apiRoot.replace(/\/+$/, '') + '/file/bot' + options.botToken + '/' + file.file_path;
  const download = await fetch(endpoint, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!download.ok || !download.body) throw Error('Voice download failed');
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of download.body) {
    total += chunk.byteLength;
    if (total > limit) throw Error('Voice size exceeded');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function transcribe(ctx: Context, options: Options, seconds: number) {
  if (!options.client) throw Error('未開啟轉錄');
  const data = await downloadMedia(ctx, options, maxAudioBytes);
  const format =
    data.toString('ascii', 0, 4) === 'OggS'
      ? ['ogg', 'audio/ogg']
      : data.toString('ascii', 4, 8) === 'ftyp'
        ? ['m4a', 'audio/mp4']
        : ['mp3', 'audio/mpeg'];
  return transcribeAudio(options.client, data, format, seconds);
}

export function speechModel() {
  return process.env.OPENAI_TRANSCRIBE_MODEL?.trim() || 'gpt-transcribe';
}

export async function transcribeAudio(
  client: OpenAI,
  data: Buffer,
  format: string[],
  seconds: number,
) {
  const model = speechModel();
  const result = await client.audio.transcriptions.create(
    {
      model,
      ...(model === 'gpt-transcribe' ? { languages: ['zh-tw'] } : { language: 'zh' }),
      file: await toFile(data, 'voice.' + format[0], { type: format[1] }),
    },
    { timeout: 30000, maxRetries: 0 },
  );
  const usage = (result as { usage?: { seconds?: number } }).usage;
  const duration = usage?.seconds ?? seconds;
  const rate = model === 'gpt-transcribe' ? 0.0045 : model === 'whisper-1' ? 0.006 : undefined;
  const official = client.baseURL.replace(/\/+$/, '') === 'https://api.openai.com/v1';
  const estimate = ' | ' + formatCost(official && rate ? (duration * rate) / 60 : undefined);
  console.info(`[OpenAI] ${model} | 語音 ${duration} 秒${estimate}`);
  return result.text.trim();
}

export function installInputs(
  router: Composer<Context>,
  db: DatabaseSync,
  owner: string,
  options: Options,
  submit: Submit,
) {
  const scope = options.botToken.split(':')[0] + ':' + owner;
  const groupId = options.groupId?.trim();
  const group =
    groupId && /^-[1-9]\d*$/.test(groupId) && Number.isSafeInteger(Number(groupId)) ? groupId : '';
  initInputs(db);
  db.prepare('DELETE FROM input_watch WHERE scope=? AND group_id<>?').run(scope, group);
  db.prepare("DELETE FROM input_reviews WHERE scope=? AND group_id<>'' AND group_id<>?").run(
    scope,
    group,
  );
  const watch = () =>
    db.prepare('SELECT enabled_at FROM input_watch WHERE scope=? AND group_id=?').get(scope, group);
  const clearGroup = () => {
    db.prepare('DELETE FROM input_watch WHERE scope=?').run(scope);
    db.prepare("DELETE FROM input_reviews WHERE scope=? AND group_id<>''").run(scope);
  };
  function store(
    kind: 'consent' | 'image' | 'voice' | 'notice',
    body: string,
    source: string,
    at: number,
  ) {
    const id = randomUUID();
    const expiry = Date.now() + (kind === 'consent' ? 600000 : reviewLifetime);
    db.prepare('INSERT INTO input_reviews VALUES(?,?,?,?,?,?,?,?)').run(
      id,
      scope,
      kind,
      kind === 'voice' || kind === 'image' ? '' : group,
      body,
      source,
      at,
      expiry,
    );
    return id;
  }
  async function reviewVoice(ctx: Context, text: string, at: number) {
    if (!text || text.length > maxReviewLength) {
      await ctx.reply('請改用較短且清楚的語音，或直接輸入文字。');
      return;
    }
    const id = store('voice', text, '語音', at);
    const keys = new InlineKeyboard()
      .text('文字正確', 'input:use:' + id)
      .text('修改文字', 'input:edit:' + id)
      .text('取消', 'input:skip:' + id);
    await ctx.reply('我聽到的是\n「' + text + '」\n\n請核對文字。確認後才會整理成任務草稿。', {
      reply_markup: keys,
    });
  }
  type Photo = Region & { file: string };
  async function reviewImage(ctx: Context, photo: Photo, at: number, edited?: string) {
    let value = edited;
    if (value === undefined) {
      try {
        value = await recognizeImage(
          await downloadMedia(ctx, options, maxImage, photo.file),
          photo,
        );
      } catch {
        await ctx.reply('圖片讀取失敗或辨識忙碌，請稍後重傳 JPG、PNG 或 WebP（10 MB 內）。');
        return;
      }
    }
    const valid = value.length > 0 && value.length <= maxReviewLength;
    const id = store('image', valid ? value : '', JSON.stringify(photo), at);
    const keys = new InlineKeyboard();
    if (valid) keys.text('確認文字並送 AI', 'input:use:' + id);
    keys.text('修改文字', 'input:edit:' + id).row();
    for (const [key, label] of Object.entries({
      top: '裁上',
      bottom: '裁下',
      left: '裁左',
      right: '裁右',
    }))
      keys.text(label, 'input:' + key + ':' + id);
    keys
      .row()
      .text('旋轉 90°', 'input:rotate:' + id)
      .text('還原', 'input:restore:' + id)
      .text('取消', 'input:skip:' + id);
    await ctx.reply(
      '本機 OCR · 尚未送 AI\n' +
        (valid ? value : value ? '文字超過 3600 字，請裁切。' : '未辨識到文字。') +
        '\n\n請核對日期與時間。每次裁去原圖一成，旋轉會重設裁切。',
      { reply_markup: keys, link_preview_options: { is_disabled: true } },
    );
  }
  async function member(ctx: Context) {
    const info = await ctx.api.getChatMember(Number(group), Number(owner)).catch(() => undefined);
    return (
      info &&
      (['member', 'administrator', 'creator'].includes(info.status) ||
        (info.status === 'restricted' && info.is_member))
    );
  }
  router.use(async (ctx, next) => {
    const message = ctx.message;
    const text = message?.text?.trim() ?? '';
    const privateOwner =
      ctx.chat?.type === 'private' &&
      String(ctx.chat.id) === (options.privateId ? options.privateId() : owner) &&
      ctx.from?.id === ctx.chat.id;
    db.prepare('DELETE FROM input_reviews WHERE scope=? AND expires<=?').run(scope, Date.now());
    if (!privateOwner) {
      if (
        !group ||
        String(ctx.chat?.id) !== group ||
        !message ||
        !['group', 'supergroup'].includes(message.chat.type)
      )
        return next();
      const enabled = watch();
      if (
        !enabled ||
        message.date * 1000 < Number(enabled.enabled_at) ||
        message.has_protected_content ||
        text.startsWith('/') ||
        text.length > maxReviewLength ||
        !looksLikeNotice(text)
      )
        return;
      if (!(await member(ctx)) || !watch()) return;
      const title = 'title' in message.chat ? message.chat.title : '群組';
      const source = '授權群組 · ' + title;
      const id = store('notice', text, source, message.date * 1000);
      const keys = new InlineKeyboard()
        .text('整理公告', 'input:use:' + id)
        .text('忽略', 'input:skip:' + id);
      await ctx.api.sendMessage(
        owner,
        `在「${title}」發現可能的待辦\n\n${text}\n\n按「整理公告」才會送至 AI 分析。`,
        {
          reply_markup: keys,
          protect_content: true,
          link_preview_options: { is_disabled: true },
        },
      );
      return;
    }
    if (text === '/reset') {
      db.prepare('DELETE FROM input_reviews WHERE scope=?').run(scope);
      return next();
    }
    if (text === '/off') {
      clearGroup();
      await ctx.reply('已停止群組監看並清除待審公告。已確認的任務仍可從 /list 查看。');
      return;
    }
    if (text === '/group' || text === '/on') {
      if (!group) {
        await ctx.reply('請先在 .env 設定 PICKUP_GROUP_ID 為指定測試群組的負數 ID，並重新啟動。');
      } else if (watch()) {
        await ctx.reply('已啟用群組 ' + group + '。使用 /off 可隨時停止。');
      } else if (text === '/group') {
        await ctx.reply('群組監看已關閉。請先取得全員同意，再用 /on 啟用。');
      } else {
        const info = await ctx.api.getChat(Number(group)).catch(() => undefined);
        if (
          !info ||
          (info.type !== 'group' && info.type !== 'supergroup') ||
          !(await member(ctx))
        ) {
          await ctx.reply('無法確認你與 Bot 的群組權限。請檢查群組 ID、成員資格與 Bot 權限。');
          return;
        }
        clearGroup();
        const id = store('consent', '', info.title, Date.now());
        await ctx.reply(
          `要啟用「${info.title}」的公告偵測嗎？\n請先取得全體成員同意。拾訊會在本機篩選新訊息，暫存候選公告並私訊給你。只有你按下「整理公告」才會將該則送給 AI。使用 /off 可停止。`,
          {
            reply_markup: new InlineKeyboard()
              .text('已取得全員同意，啟用', 'input:enable:' + id)
              .row()
              .text('取消', 'input:skip:' + id),
          },
        );
      }
      return;
    }
    const photo = message?.photo?.at(-1) ?? message?.document;
    if (message && photo) {
      if (
        (photo.file_size ?? 0) > maxImage ||
        ('mime_type' in photo &&
          !['image/jpeg', 'image/png', 'image/webp'].includes(photo.mime_type || ''))
      ) {
        await ctx.reply('請傳 10 MB 以內的 JPG、PNG 或 WebP。');
        return;
      }
      await ctx.reply('正在本機辨識圖片，請稍候。');
      await reviewImage(
        ctx,
        { file: photo.file_id, angle: 0, top: 0, bottom: 0, left: 0, right: 0 },
        message.date * 1000,
      );
      return;
    }
    if (message?.voice) {
      if (!options.client) {
        await ctx.reply('未啟用語音轉錄，請傳送文字。');
        return;
      }
      const voice = message.voice;
      if (voice.duration > 60 || (voice.file_size ?? 0) > maxAudioBytes) {
        await ctx.reply('請傳送 60 秒內且不超過 5 MiB 的語音。');
        return;
      }
      if (options.reserveAI && !options.reserveAI()) {
        await ctx.reply('今日 AI 額度已用完，台北時間午夜重置。');
        return;
      }
      let transcript: string;
      try {
        transcript = await transcribe(ctx, options, voice.duration);
      } catch {
        await ctx.reply('語音轉錄失敗，請確認模型權限與網路，再傳一次或改用文字。');
        return;
      }
      await reviewVoice(ctx, transcript, message.date * 1000);
      return;
    }
    if (text && !text.startsWith('/')) {
      const editing = db
        .prepare(
          "DELETE FROM input_reviews WHERE scope=? AND kind='editing' RETURNING received,source",
        )
        .get(scope);
      if (editing) {
        if (editing.source)
          await reviewImage(
            ctx,
            JSON.parse(String(editing.source)),
            Number(editing.received),
            text,
          );
        else await reviewVoice(ctx, text, Number(editing.received));
        return;
      }
    }
    const match =
      /^input:(enable|use|edit|skip|rotate|restore|top|bottom|left|right):([a-f0-9-]{36})$/.exec(
        ctx.callbackQuery?.data ?? '',
      );
    if (!match) return next();
    await ctx.answerCallbackQuery().catch(() => {});
    const action = match[1];
    const id = match[2]!;
    const record = db
      .prepare('DELETE FROM input_reviews WHERE scope=? AND id=? RETURNING *')
      .get(scope, id);
    await ctx.editMessageReplyMarkup().catch(() => {});
    if (!record) {
      await ctx.reply('此操作已處理或過期。');
      return;
    }
    if (action === 'skip') {
      await ctx.reply('已取消。');
    } else if (
      action === 'enable' &&
      record.kind === 'consent' &&
      record.group_id === group &&
      group
    ) {
      db.prepare('INSERT OR REPLACE INTO input_watch VALUES(?,?,?)').run(
        scope,
        group,
        Math.floor(Date.now() / 1000) * 1000,
      );
      await ctx.reply('已啟用「' + record.source + '」的公告偵測。輸入 /off 即可停止。');
    } else if (record.kind === 'image' && action === 'use' && record.body) {
      await submit(String(record.body), Number(record.received), '圖片 OCR');
    } else if (
      record.kind === 'image' &&
      action &&
      ['rotate', 'restore', 'top', 'bottom', 'left', 'right'].includes(action)
    ) {
      const photo: Photo = JSON.parse(String(record.source));
      if (action === 'rotate' || action === 'restore') {
        photo.angle = action === 'rotate' ? (photo.angle + 90) % 360 : 0;
        photo.top = photo.bottom = photo.left = photo.right = 0;
      } else {
        const edge = action as keyof Region;
        photo[edge]++;
        if (photo.top + photo.bottom > 9 || photo.left + photo.right > 9) photo[edge]--;
      }
      await reviewImage(ctx, photo, Number(record.received));
    } else if (action === 'edit' && (record.kind === 'voice' || record.kind === 'image')) {
      db.prepare("DELETE FROM input_reviews WHERE scope=? AND kind='editing'").run(scope);
      const editId = randomUUID();
      db.prepare("INSERT INTO input_reviews VALUES(?,?,'editing','','',?,?,?)").run(
        editId,
        scope,
        record.kind === 'image' ? String(record.source) : '',
        Number(record.received),
        Date.now() + 300000,
      );
      await ctx.reply('請在 5 分鐘內傳送修正後的完整文字，我會再請你核對。', {
        reply_markup: new InlineKeyboard().text('取消修改', 'input:skip:' + editId),
      });
    } else if (
      action === 'use' &&
      record.kind === 'notice' &&
      record.group_id === group &&
      watch()
    ) {
      if (!(await member(ctx)) || !watch()) {
        await ctx.reply('無法確認群組成員資格或授權，未送出公告。');
        return;
      }
      await submit(String(record.body), Number(record.received), String(record.source));
    } else if (action === 'use' && record.kind === 'voice') {
      await submit(String(record.body), Number(record.received), String(record.source));
    } else {
      await ctx.reply('這個操作已失效。');
    }
  });
}

export function initInputs(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS input_watch(
      scope TEXT PRIMARY KEY, group_id TEXT NOT NULL, enabled_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS input_reviews(
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL, group_id TEXT NOT NULL,
      body TEXT NOT NULL, source TEXT NOT NULL, received INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS review_owner ON input_reviews(scope,kind);
  `);
}
