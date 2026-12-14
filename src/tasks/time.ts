export const DAY = 86_400_000;
export const TAIPEI_OFFSET = 8 * 3_600_000;
export const stamp = (ms: number) =>
  new Date(ms + TAIPEI_OFFSET).toISOString().slice(0, 16).replace('T', ' ').replaceAll('-', '/');

export function dateMs(s: string) {
  if (!/^\d{4}\/\d\d\/\d\d \d\d:\d\d$/.test(s)) throw Error('時間格式錯誤');
  const n = Date.parse(s.replaceAll('/', '-').replace(' ', 'T') + ':00+08:00');
  if (!Number.isFinite(n) || stamp(n) !== s) throw Error('日期不存在');
  return n;
}
