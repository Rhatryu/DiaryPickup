// From pickup/: node report/更新改期重播.mjs [--check]
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const file = new URL('./改期操作重播.html', import.meta.url)
const html = readFileSync(file, 'utf8')
const log = execSync('npm run replay', {
  cwd: new URL('../', import.meta.url),
  encoding: 'utf8', windowsHide: true,
}).replaceAll('\r\n', '\n').trim()

// Keep the original log and the exact message text together. Reject an
// unfamiliar scenario instead of showing the wrong narration over new data.
const header = /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2})  (小晴|拾訊|檢核通過)\n/gm
const matches = [...log.matchAll(header)]
const end = log.lastIndexOf('\n檢核通過 · ')
assert.ok(end > matches.at(-1)?.index, '找不到成功結束的檢核訊息')
const records = matches.map((match, i) => {
  const text = log.slice(match.index + match[0].length, matches[i + 1]?.index ?? end).trimEnd()
  const buttons = [...text.matchAll(/〔([^〕]+)〕/g)].map(m => m[1])
  return { at: match[1], who: match[2], text: text.split('\n〔')[0], buttons }
})
const groups = [[0, 1], [2, 3], [4, 5], [6, 7], [8], [9, 10], [11, 12], [13, 14]]
const roles = ['小晴 拾訊', '小晴 拾訊', '小晴 拾訊', '小晴 拾訊', '檢核通過', '拾訊 檢核通過', '小晴 拾訊', '小晴 拾訊']
const steps = groups.map(group => group.map(i => records[i]))
assert.equal(records.length, groups.flat().length, '重播結構已變動，請同步更新分鏡')
assert.deepEqual(steps.map(step => step.map(event => event.who).join(' ')), roles)
for (const step of steps) assert.ok(step.every(event => event.at === step[0].at))
for (const index of [1, 3, 6]) {
  const choice = steps[index][0].text.match(/^點選「(.+)」$/)?.[1]
  assert.ok(steps[index-1].some(event => event.buttons.includes(choice)), '操作按鈕與原始輸出不一致')
}
const schedules = [1, 3].map(index => {
  const text = steps[index][1].text
  const due = text.match(/^截止 (\d{4}\/\d{2}\/\d{2} \d{2}:\d{2})$/m)?.[1]
  const alarm = text.match(/^提醒 (\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}):00$/m)?.[1]
  assert.ok(due && alarm, '找不到截止或提醒時間')
  return { due, alarm }
})
assert.equal(steps[4][0].at, schedules[0].alarm)
assert.equal(steps[5][0].at, schedules[1].alarm)
assert.match(steps[4][0].text, /送出 0 則提醒/)
assert.match(steps[5][1].text, /送出 1 則提醒/)
assert.match(steps[6][1].text, /已標記完成/)
assert.equal(steps[7][0].text, '/list')
assert.match(steps[7][1].text, /沒有未完成任務/)

const marker = /(<script id="record" type="application\/json">)[\s\S]*?(<\/script>)/
assert.ok(marker.test(html), 'HTML 缺少重播資料區')
const data = JSON.stringify({ log, steps, schedules }, null, 2).replaceAll('<', '\\u003c')
const updated = html.replace(marker, (_, open, close) => open + '\n' + data + '\n' + close)
if (process.argv.includes('--check')) {
  assert.equal(updated === html, true, '展示與最新重播不一致，請執行 node report/更新改期重播.mjs')
  console.log('8 步展示與 npm run replay 輸出一致。')
} else {
  writeFileSync(file, updated)
  console.log('已更新「改期操作重播.html」，共 8 步、' + records.length + ' 筆紀錄。')
}
