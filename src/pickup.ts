import {DatabaseSync} from 'node:sqlite'
import {InlineKeyboard, type Bot,type Composer,type Context} from 'grammy'
import {stamp,type Card,type Input,type Candidate} from './extract.js'

export function install(bot:Bot,db:DatabaseSync,chat:string,parse:(pair:Input[],candidates:Candidate[])=>Promise<Card|null>,demo=0,now=Date.now,router:Composer<Context>=bot){
  if(!/^[1-9]\d*$/.test(chat)) throw Error('拾訊需使用個人聊天室數字 ID')
  if(!Number.isInteger(demo)||demo<0||demo>86400) throw Error('DEMO_SECONDS 應為 0 至 86400')
  db.exec(`CREATE TABLE IF NOT EXISTS inbox(chat TEXT PRIMARY KEY, last INTEGER, first TEXT);
    CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,chat TEXT,card TEXT,originals TEXT,
    state TEXT DEFAULT 'draft',due INTEGER,alarm INTEGER,sent INTEGER,attempts INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS alarms ON tasks(chat,state,alarm);`)
  db.prepare("UPDATE tasks SET state='unknown' WHERE chat=? AND state='sending'").run(chat)
  const send=(text:string,keyboard?:InlineKeyboard)=>bot.api.sendMessage(chat,text,{reply_markup:keyboard})
  const done=(id:number)=>new InlineKeyboard().text('已完成','done:'+id)
  const help='直接傳「明天 18:00 交簡報」即可確認建立。之後可傳「簡報改到後天 15:00」。/list 查看編號，/move 3 明天 18:00 指定改期，/reset 清除未確認草稿。台北時間。公告存於本機，文字及近期待辦標題、期限會送 OpenAI 分析。'
  const lookup=(id:number)=>db.prepare('SELECT * FROM tasks WHERE chat=? AND id=?').get(chat,id)
  function discardChanges(target:number){
    db.prepare("UPDATE tasks SET state='cancelled' WHERE chat=? AND state='draft' AND json_extract(card,'$.target')=?").run(chat,target)
  }
  async function preview(id:number,card:Card){
    const keyboard=new InlineKeyboard()
    const changing=!!card.target
    const options=card.dates.map((date,index)=>{
      const label=changing?'改至':card.dates.length===1?'確認建立':'採用'
      keyboard.text(label+' '+stamp(date),index+':'+id).row()
      return card.sources[index]+' · '+stamp(date)
    })
    const before=changing?lookup(card.target!):undefined
    const status=before?'原截止 '+stamp(Number(before.due))+'，確認前保留原排程':'尚未排提醒'
    const prompt=changing?'確認改期？':options.length>1?'要採用哪個截止時間？':'確認建立提醒？'
    await send(['【'+(changing?'改期確認':'任務草稿')+'】'+card.title,card.notes,status,prompt+'（台北時間）',...options].join('\n'),
      keyboard.text(changing?'保留原期限':'取消建立','cancel:'+id))
  }
  router.use(async(ctx,next)=>{
    if(String(ctx.chat?.id)===chat && String(ctx.from?.id)===chat && ctx.chat?.type==='private') await next()
    else if(ctx.callbackQuery) await ctx.answerCallbackQuery('無操作權限')
  })
  router.on('message:text',async ctx=>{
    let text=ctx.message.text.trim()
    const mid=ctx.message.message_id
    const row=db.prepare('SELECT * FROM inbox WHERE chat=?').get(chat)
    if(row && Number(row.last)>=mid) return
    const save=(i?:Input)=>db.prepare('INSERT OR REPLACE INTO inbox VALUES(?,?,?)').run(chat,mid,i?JSON.stringify(i):null)
    if(text==='/reset'){
      save()
      db.prepare("UPDATE tasks SET state='cancelled' WHERE chat=? AND state='draft'").run(chat)
      await send('已清除未確認內容，已建立的提醒不受影響。');return
    }
    if(text==='/list'){
      const drafts=db.prepare("SELECT * FROM tasks WHERE chat=? AND state='draft' ORDER BY id DESC LIMIT 5").all(chat)
      for(const draft of drafts) await preview(Number(draft.id),JSON.parse(String(draft.card)))
      const rows=db.prepare("SELECT * FROM tasks WHERE chat=? AND state IN ('active','sent','unknown') ORDER BY due LIMIT 10").all(chat)
      if(!rows.length) await send('目前沒有未完成任務。')
      for(const t of rows) await send('#'+t.id+' '+JSON.parse(String(t.card)).title+'｜截止 '+stamp(Number(t.due))+'\n'+
        (t.state==='active'?'提醒 '+stamp(Number(t.alarm)):t.state==='sent'?'已提醒':'送達狀態未明，請手動確認'),done(Number(t.id)))
      return
    }
    const move=/^\/move\s+#?(\d+)\s+([\s\S]+)$/.exec(text)
    if(!text||text.startsWith('/')&&!move){await send(help);return}
    const forced=move?Number(move[1]):undefined
    const rows=db.prepare(`SELECT * FROM tasks WHERE chat=? AND state IN ('active','sent','unknown','draft')
      AND (? IS NULL OR id=?) ORDER BY id DESC LIMIT 20`).all(chat,forced??null,forced??null)
    const candidates:Candidate[]=[]
    for(const task of rows){
      const card:Card=JSON.parse(String(task.card))
      if(task.state==='draft' && card.target)continue
      candidates.push({id:Number(task.id),title:card.title,deadlines:task.due?[stamp(Number(task.due))]:card.dates.map(stamp)})
    }
    if(move){
      if(!candidates.length){await send('找不到指定任務，請用 /list 查看編號。');return}
      text=candidates[0]!.title+' 改至 '+move[2]
    }
    const inputs:Input[]=[{text,at:ctx.message.date*1000}]
    if(row?.first && !move)inputs.unshift(JSON.parse(String(row.first)))
    let card:Card|null
    try{card=await parse(inputs,candidates)}catch{
      await send('分析失敗，請稍後重傳。');return
    }
    if(card?.target===-1 && !move){
      await send('請用 /list 查任務編號，再傳 /move 編號 新日期與時間。');return
    }
    if(!card||card.dates.some(d=>d<=now())){
      save()
      await send('無法確認未來期限，請傳一件事並寫明日期和時間，例如「明天 18:00 交簡報」。');return
    }
    const target=forced??card.target
    if(target && !candidates.some(item=>item.id===target)){
      await send('請用 /list 查任務編號，再傳 /move 編號 新日期與時間。');return
    }
    const previous=target?lookup(target):undefined
    let replacedDraft:number|undefined
    if(previous){
      const old:Card=JSON.parse(String(previous.card))
      card.title=old.title
      if(card.notes==='無')card.notes=old.notes
      if(previous.state==='draft'){
        const latest=card.dates.length-1
        if(card.dates[latest]!==old.dates[0] && old.dates[0]!>now()){
          card.dates=[old.dates[0]!,card.dates[latest]!]
          card.sources=[old.sources[0]!,card.sources[latest]!]
        }
        replacedDraft=Number(previous.id)
        card.target=undefined
      }else{
        if(!['active','sent','unknown'].includes(String(previous.state))){
          await send('任務狀態已變更，請稍後查看 /list。');return
        }
        card.target=Number(previous.id)
        const choices=card.dates.map((date,i)=>({date,source:card.sources[i]!})).filter(x=>x.date!==previous.due)
        if(!choices.length){await send('「'+old.title+'」已採用此期限，保留原提醒。');return}
        card.dates=choices.map(x=>x.date)
        card.sources=choices.map(x=>x.source)
      }
      inputs.unshift(...JSON.parse(String(previous.originals)))
    }
    db.exec('BEGIN IMMEDIATE')
    let id:number
    try{
      save()
      if(card.target)discardChanges(card.target)
      if(replacedDraft)db.prepare("UPDATE tasks SET state='replaced' WHERE id=?").run(replacedDraft)
      id=Number(db.prepare('INSERT INTO tasks(chat,card,originals) VALUES(?,?,?)').run(chat,JSON.stringify(card),JSON.stringify(inputs)).lastInsertRowid)
      db.exec('COMMIT')
    }catch(e){db.exec('ROLLBACK');throw e}
    await preview(id,card)
  })
  router.on('callback_query:data',async ctx=>{
    await ctx.answerCallbackQuery().catch(()=>{})
    const m=/^(0|1|cancel|done):(\d+)$/.exec(ctx.callbackQuery.data)
    if(!m)return
    const op=m[1],id=Number(m[2])
    const t=db.prepare('SELECT * FROM tasks WHERE chat=? AND id=?').get(chat,id)
    if(!t|| (op==='done'?!['active','sent','unknown'].includes(String(t.state)):t.state!=='draft')){
      await send('這個操作已處理或已失效。');return
    }
    const c:Card=JSON.parse(String(t.card))
    let result:string
    if(op==='done'||op==='cancel'){
      if(op==='done')discardChanges(id)
      db.prepare('UPDATE tasks SET state=? WHERE id=?').run(op==='done'?'done':'cancelled',id)
      result=op==='done'?'已標記完成：'+c.title+'，這項任務之後不會再通知你。':c.target?'已保留原期限。':'已取消建立，未排提醒。'
    }else{
      const due=c.dates[Number(op)]!, n=now()
      if(!due||due<=n){await send('該期限已過，請重新選擇。');return}
      const alarm=demo?Math.min(n+demo*1000,due):due-n>3600000?due-3600000:due
      db.exec('BEGIN IMMEDIATE')
      try{
        if(c.target){
          const replaced=db.prepare("UPDATE tasks SET state='replaced' WHERE id=? AND chat=? AND state IN ('active','sent','unknown')").run(c.target,chat)
          if(!replaced.changes){
            db.exec('ROLLBACK')
            await send('原任務已更新、完成或正在發送，請用 /list 重新確認。')
            return
          }
        }
        db.prepare("UPDATE tasks SET state='active',due=?,alarm=? WHERE id=?").run(due,alarm,id)
        db.exec('COMMIT')
      }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error}
      result=`${c.target?'已更新提醒':'已建立提醒'}！ #${id}
【任務卡片】
標題：${c.title}
時間：截止 ${stamp(due)}（${demo?'展示模式 ':''}提醒：${stamp(alarm)}:${String(new Date(alarm).getUTCSeconds()).padStart(2,'0')}）
來源：${c.sources.join('、')}
備註：${c.notes}
到時間會提醒你一次，按「已完成」就不會再通知。`
    }
    await ctx.editMessageReplyMarkup().catch(()=>{})
    await send(result,op==='0'||op==='1'?done(id):undefined)
  })
  return async function tick(){
    const rows=db.prepare("SELECT * FROM tasks WHERE chat=? AND state='active' AND alarm<=?").all(chat,now())
    for(const t of rows){
      const id=Number(t.id)
      if(!db.prepare("UPDATE tasks SET state='sending' WHERE id=? AND state='active'").run(id).changes)continue
      const c:Card=JSON.parse(String(t.card))
      try{
        await send(`提醒你：${c.title}\n截止時間：${stamp(Number(t.due))}\n已經處理好了嗎？`,done(id))
      }catch(e){
        // Only retry explicit rejection. A connection loss may follow successful delivery.
        const err=e as {error_code?:number,parameters?:{retry_after?:number}}
        const retry=err.error_code===429 && Number(t.attempts)<3
        db.prepare('UPDATE tasks SET state=?,alarm=?,attempts=attempts+1 WHERE id=?').run(retry?'active':'unknown',now()+1000*(err.parameters?.retry_after??30),id)
        console.error('提醒發送異常',id,retry?'稍後重試':'請確認送達狀態')
        continue
      }
      db.prepare("UPDATE tasks SET state='sent',sent=? WHERE id=?").run(now(),id)
    }
  }
}


