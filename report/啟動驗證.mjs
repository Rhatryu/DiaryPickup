// 執行 npm run build 後用 node report/啟動驗證.mjs。全程不載入專案 .env。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdtemp, rm, rmdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const entry = fileURLToPath(new URL('../dist/src/main.js', import.meta.url))
await access(entry).catch(() => { throw Error('找不到 dist/src/main.js，請先執行 npm run build。') })
const token = '1:offline_test'
const bot = { id: 1, is_bot: true, first_name: '拾訊', username: 'pickup_offline_bot' }
const student = { id: 22, is_bot: false, first_name: '小晴' }
const chat = { id: student.id, type: 'private', first_name: student.first_name }
const title = '上傳期末專題簡報'
const notice = '明天 18:00 前上傳期末專題簡報。'
const updates = []
const replies = []
let sequence = 0, updateId = 0, modelCalls = 0
let failure

function message(from, text, reply_markup) {
  return { message_id: ++sequence, date: Math.floor(Date.now() / 1000), chat, from, text, reply_markup }
}
function send(text) {
  updates.push({ update_id: ++updateId, message: message(student, text) })
}
function click(card, label) {
  const button = card.reply_markup?.inline_keyboard.flat().find(b => b.text.startsWith(label))
  assert.ok(button?.callback_data, '缺少按鈕「' + label + '」')
  updates.push({
    update_id: ++updateId,
    callback_query: { id: String(updateId), from: student, chat_instance: 'demo', message: card, data: button.callback_data },
  })
}
function completion(body) {
  const request = JSON.parse(body.messages.at(-1).content)
  assert.equal(body.model, 'offline')
  assert.equal(body.response_format.type, 'json_schema')
  assert.deepEqual(request.messages.map(m => m.text), [notice])
  assert.deepEqual(request.candidates, [])
  modelCalls++
  const task = {
    title, category: '課業', notes: '', target: 0,
    deadlines: [{ day: '明天', time: '18:00', source: '課程公告', message: 0 }],
    reminderDay: '', reminderTime: '', reminderMessage: 0, leadMinutes: null,
  }
  return { choices: [{ message: { role: 'assistant', content: JSON.stringify({ tasks: [task] }) } }] }
}
async function telegram(method, body) {
  switch (method) {
    case 'getMe': return bot
    case 'deleteWebhook':
    case 'answerCallbackQuery':
    case 'editMessageReplyMarkup': return true
    case 'getUpdates':
      if (!updates.length) await wait(50)
      return updates.splice(0, 1)
    case 'sendMessage': {
      assert.equal(String(body.chat_id), String(student.id))
      const reply = message(bot, body.text, body.reply_markup)
      replies.push(reply)
      return reply
    }
    default: throw Error('未預期的 Telegram 動作 ' + method)
  }
}

const server = createServer(async (req, res) => {
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    let result
    if (req.url === '/v1/chat/completions') {
      assert.equal(req.headers.authorization, 'Bearer offline')
      result = completion(body)
    } else {
      const prefix = '/bot' + token + '/'
      assert.ok(req.url.startsWith(prefix))
      result = { ok: true, result: await telegram(req.url.slice(prefix.length), body) }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
  } catch (error) {
    failure ??= error
    res.writeHead(400).end()
  }
})

// Fail on an unexpected response, a failed subprocess, or a missing reply.
async function until(check, step) {
  for (let i = 0; i < 400; i++) {
    if (failure) throw failure
    if (check()) return
    await wait(25)
  }
  throw Error('逾時，未完成「' + step + '」')
}
async function reply(index, pattern) {
  await until(() => replies[index], String(pattern))
  assert.match(replies[index].text, pattern)
  return replies[index]
}

const cwd = await mkdtemp(join(tmpdir(), 'pickup-check-'))
const file = join(cwd, 'data', 'pickup.sqlite')
let child, closed, db
const stop = () => { failure ??= Error('已中止驗證') }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  console.log('拾訊｜主程式離線啟動驗證\nTelegram 及 OpenAI 均由 127.0.0.1 模擬，使用獨立暫存資料庫。')
  child = spawn(process.execPath, [entry], {
    cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: String(student.id), TELEGRAM_API_ROOT: base,
      OPENAI_API_KEY: 'offline', OPENAI_MODEL: 'offline', OPENAI_BASE_URL: base + '/v1', DEMO_SECONDS: '1',
    },
  })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  child.on('error', error => { failure ??= error })
  closed = new Promise(resolve => child.once('close', code => {
    failure ??= Error('主程式提前結束，代碼 ' + code + '\n' + output)
    resolve()
  }))
  await until(() => output.includes('拾訊已啟動'), '啟動')
  send('/start')
  await reply(0, /直接傳[\s\S]*展示模式/)
  console.log('1. dist/src/main.js 已啟動，/start 回傳使用說明與展示模式。')
  db = new DatabaseSync(file, { readOnly: true })
  const tasks = db.prepare('SELECT state, due, alarm, sent FROM tasks ORDER BY id')
  const state = () => tasks.get()?.state
  send(notice)
  const draft = await reply(1, /任務草稿[\s\S]*尚未排提醒/)
  assert.ok(draft.text.includes(title))
  assert.equal(state(), 'draft')
  assert.equal(tasks.get().alarm, null)
  console.log('2. 單則輸入「' + notice + '」產生一張待確認草稿，尚未排提醒。')
  click(draft, '確認建立')
  const active = await reply(2, /已建立提醒[\s\S]*展示模式/)
  assert.equal(state(), 'active')
  assert.ok(tasks.get().alarm < tasks.get().due)
  console.log('3. 點選草稿實際回傳的確認按鈕，' + active.text.split('\n').slice(2, 4).join('，') + '。')
  const alarm = await reply(3, /^提醒你/)
  assert.ok(alarm.text.includes(title))
  await until(() => state() === 'sent', '提醒送達')
  const { alarm: expected, sent } = tasks.get()
  assert.ok(sent >= expected)
  console.log('4. 排程推播「' + title + '」，較設定時間晚 ' + (sent - expected) + ' 毫秒觸發。')
  click(alarm, '已完成')
  await reply(4, /已標記完成/)
  assert.equal(state(), 'done')
  console.log('5. 點選通知的「已完成」，SQLite 任務狀態已更新為 done。')
  send('/list')
  const list = await reply(5, /目前沒有未完成任務/)
  await wait(1200)
  if (failure) throw failure
  assert.equal(replies.length, 6)
  assert.equal(tasks.all().length, 1)
  assert.equal(modelCalls, 1)
  console.log('6. /list 回覆「' + list.text + '」再觀察 1.2 秒，沒有重複推播。')
} finally {
  db?.close()
  if (child && child.exitCode === null && child.signalCode === null) child.kill()
  await closed
  server.close()
  server.closeAllConnections()
  // Remove only known files from this run. Never recurse into an existing directory.
  for (const suffix of ['', '-journal', '-shm', '-wal']) await rm(file + suffix, { force: true })
  await rmdir(join(cwd, 'data')).catch(error => { if (error.code !== 'ENOENT') throw error })
  await rmdir(cwd)
  process.off('SIGINT', stop)
  process.off('SIGTERM', stop)
}
console.log('驗證通過。模擬模型呼叫 1 次、任務 1 筆、提醒 1 則。測試程序已停止，暫存資料已清除。')
