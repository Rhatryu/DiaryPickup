import { dateMs, stamp } from './time.js';
import { type Card } from './model.js';

const day = 86_400_000;

export function period(text: string, now: number) {
  const key = text
    .replace(/[？?！!\s。]/g, '')
    .replaceAll('周', '週')
    .replace(/沒做完?$/, '未完成');
  const names: Record<string, string> = {
    '/list': '全部',
    '/today': '今天',
    '/week': '本週',
    '/tomorrow': '明天',
  };
  const match =
    /^(?:幫我|請)?(?:查一下|查詢|看看|列出|顯示)?(今天|明天|本週|這週|這星期|下週|全部|目前)?(?:我)?(?:還)?(?:有哪些|有什麼|要做什麼|有幾個|要交什麼|有|的)?(?:未完成的?)?(?:待辦事項|待辦|任務|提醒|事情|作業|清單)?(?:嗎|呢)?$/.exec(
      key,
    );
  const name = Object.hasOwn(names, key)
    ? names[key]
    : match && /待辦|任務|提醒|清單|作業|有什麼|有哪些|要做什麼|要交什麼|事情/.test(key)
      ? match[1] || '全部'
      : undefined;
  if (!name) return;
  const midnight = dateMs(stamp(now).slice(0, 10) + ' 00:00');
  if (['全部', '目前'].includes(name))
    return { name: '全部', start: 0, end: Number.MAX_SAFE_INTEGER };
  if (['今天', '明天'].includes(name)) {
    const start = midnight + (name === '明天' ? day : 0);
    return { name, start, end: start + day };
  }
  const weekday = (new Date(midnight + 8 * 3600000).getUTCDay() + 6) % 7;
  const start = midnight + ((name === '下週' ? 7 : 0) - weekday) * day;
  return { name, start, end: start + 7 * day };
}

export function dayOnly(c: Card) {
  return c.missing === 'time' && c.partialDate && c.sources.length === 1
    ? c.partialDate
    : undefined;
}
// Midnight is only a calendar index for date-range queries.

export function deadline(c: Card, due: number) {
  const date = dayOnly(c);
  return date ? date + '（截止時刻未公布）' : stamp(due);
}

export function alarmFor(card: Card, due: number, now: number, demo: number) {
  if (card.reminderAt !== undefined) return card.reminderAt;
  const date = dayOnly(card);
  if (date) {
    if (demo) return Math.min(now + demo * 1000, due + day - 1);
    const morning = dateMs(date + ' 09:00');
    return morning > now ? morning : Math.min(now + 60000, due + day - 1);
  }
  if (card.leadMinutes !== undefined) return due - card.leadMinutes * 60000;
  if (demo) return Math.min(due, now + demo * 1000);
  return due - now > 3600000 ? due - 3600000 : due;
}

export function withSeconds(value: number) {
  return stamp(value) + ':' + String(new Date(value).getUTCSeconds()).padStart(2, '0');
}

// Only short, unambiguous fragments can implicitly fill a pending draft.
// A separate announcement must still go through normal task matching.

export function isFragment(text: string) {
  return (
    /^(?:(?:今天|明天|後天|大後天|(?:本|下|這)?(?:週|星期|禮拜)[一二三四五六日天]|(?:\d{4}[年/-])?\d{1,2}[月/-]\d{1,2}[日號]?)\s*)?(?:(?:早上|上午|下午|晚上|中午|傍晚)?\s*(?:\d{1,2}[:：]\d{2}|[零一二三四五六七八九十兩\d]{1,3}點(?:半|\d{1,2}分)?))?[。！!]?$/.test(
      text,
    ) && /[今天明後週期拜月點\d]/.test(text)
  );
}
