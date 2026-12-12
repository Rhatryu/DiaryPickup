import {existsSync,mkdirSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {loadAppConfig} from './config.js'
import {createOpenAIClient} from './openai.js'
import {createTelegramBot} from './telegram.js'
import {extract} from './extract.js'
import {install} from './pickup.js'
import {pairIfNeeded} from './pair.js'

async function main(){
  if(!existsSync('.env') && !process.env.TELEGRAM_BOT_TOKEN && existsSync('../telegram-openai-test/.env')){
    console.log('使用同層測試專案的本機設定，正式部署請建立 pickup/.env')
    const dotenv=await import('dotenv')
    dotenv.config({path:'../telegram-openai-test/.env'})
  }
  const {telegram,openai}=loadAppConfig()
  mkdirSync('data',{recursive:true})
  const db=new DatabaseSync('data/pickup.sqlite')
  const bot=createTelegramBot(telegram.botToken,{apiRoot:telegram.apiRoot})
  const client=createOpenAIClient(openai)
  const demo=Number(process.env.DEMO_SECONDS||0)
  if(!Number.isInteger(demo)||demo<0||demo>86400) throw Error('Invalid DEMO_SECONDS')
  let tick:()=>Promise<void>=async()=>{}
  pairIfNeeded(bot,db,telegram.botToken.split(':')[0]!,telegram.chatId,(chat,router)=>{
    telegram.chatId=chat
    tick=install(bot,db,chat,(inputs,candidates)=>extract(client,openai.model,inputs,candidates),demo,Date.now,router)
  })
  bot.catch(async ({ctx})=>{
    console.error('處理更新失敗',ctx.update.update_id)
    if(String(ctx.chat?.id)===telegram.chatId) await ctx.reply('處理異常，請用 /list 確認已建立的任務，或 /reset 後重試。').catch(()=>{})
  })
  let busy=false
  const timer=setInterval(async()=>{
    if(busy)return
    busy=true
    try{await tick()}catch{console.error('排程檢查失敗')}finally{busy=false}
  },1000)
  for(const sig of ['SIGTERM','SIGINT'] as const) process.once(sig,()=>{if(bot.isRunning())void bot.stop()})
  try{
    await bot.start({allowed_updates:['message','callback_query'],onStart:()=>console.log('拾訊已啟動')})
  }finally{clearInterval(timer)}
}
main().catch(()=>{console.error('拾訊啟動或輪詢失敗，請檢查 .env、網路與重複執行的 Bot。');process.exitCode=1})


