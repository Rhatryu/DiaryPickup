import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {Bot} from 'grammy'
import {dashboard} from '../src/dashboard.js'
import {install} from '../src/pickup.js'
import {createOpenAIClient} from '../src/openai.js'

test('個人空間拒絕無憑證存取，網頁新增、確認、完成與 Telegram 共享紀錄',async t=>{
  const db=new DatabaseSync(':memory:')
  const bot=new Bot('1:mock')
  const output:string[]=[]
  bot.api.config.use(async(_,method,payload)=>{
    if(method==='sendMessage')output.push((payload as {text:string}).text)
    return {ok:true,result:true} as never
  })
  const app=install(bot,db,'22',async()=>[{title:'繳交報告',notes:'一份',category:'課業',sources:['網頁'],dates:[],partialDate:'2099/01/05',missing:'time'}],0,Date.now,bot,{
    client:createOpenAIClient({apiKey:'fake'}),botToken:'1:mock',apiRoot:'http://127.0.0.1'
  })
  let resolve!:(u:URL)=>void
  const promise=new Promise<URL>(r=>resolve=r)
  const log=t.mock.method(console,'log',(msg:string)=>resolve(new URL(msg.slice(msg.indexOf('http')))))
  let requests=0
  const close=dashboard(db,'22','1',app,async()=>{
    requests++
    return {summary:'測試摘要',focus:[]}
  })
  t.after(()=>{close();db.close()})
  const url=await promise
  log.mock.restore()
  assert.equal((await fetch(url.origin+'/api')).status,403)
  assert.match(await (await fetch(url.origin)).text(),/今天的重點/)
  async function call(body?:object){
    const r=await fetch(url.origin+'/api',{method:body?'POST':'GET',headers:{authorization:'Bearer '+url.hash.slice(1)},body:body?JSON.stringify(body):undefined})
    assert.equal(r.status,200)
    return await r.json() as {items:Array<{state:string,alarm:string}>}
  }
  await call({text:'2099/01/05 交報告'})
  assert.equal((await call()).items[0]?.state,'draft')
  const headers={authorization:'Bearer '+url.hash.slice(1)}
  const endpoint=url.origin+'/brief'
  assert.equal((await (await fetch(endpoint,{headers})).json() as {mode:string}).mode,'local')
  assert.equal(requests,0)
  assert.equal((await fetch(endpoint,{headers,method:'POST'})).status,200)
  assert.equal(requests,1)
  await call({action:'0:1'})
  assert.equal((await call()).items[0]?.alarm,'2099/01/05 09:00')
  await call({action:'done:1'})
  assert.equal((await call()).items[0]?.state,'done')
  assert.match(output.at(-1)!,/已標記完成/)
})
