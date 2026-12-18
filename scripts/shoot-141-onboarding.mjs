import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { createHmac, createHash } from 'node:crypto'
const req = createRequire('/root/办公/影视工具-测试/package.json')
const puppeteer = req('puppeteer-core')
const EXEC='/root/.cache/puppeteer/chrome-headless-shell/linux-153.0.8010.36/chrome-headless-shell-linux64/chrome-headless-shell'
const cred=readFileSync('/dsh/.credentials.yaml','utf8')
const secretB64=/secret:\s*([A-Za-z0-9_\-]+)/.exec(cred)[1]
const secret=Buffer.from(secretB64.replaceAll('-','+').replaceAll('_','/'),'base64')
const b64url=(b)=>Buffer.from(b).toString('base64').replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
const authority='192.168.3.6:3080'
const name='dsh-auth-'+b64url(createHash('sha256').update(authority).digest())
const now=Date.now()
const body=b64url(Buffer.from(JSON.stringify({version:1,authority,issuedAt:now,expiresAt:now+3600000})))
const sig=b64url(createHmac('sha256',secret).update(body).digest())
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms))
const b=await puppeteer.launch({executablePath:EXEC,headless:true,args:['--no-sandbox','--disable-dev-shm-usage'],defaultViewport:{width:1280,height:735}})
const p=await b.newPage()
const errs=[]; p.on('pageerror',e=>errs.push(String(e)))
await p.evaluateOnNewDocument(()=>{try{Object.defineProperty(navigator,'languages',{get:()=>['zh-CN','zh']});Object.defineProperty(navigator,'language',{get:()=>'zh-CN'});localStorage.removeItem('agnes-onboarding-dismissed')}catch{}})
await b.setCookie({name,value:`v1.${body}.${sig}`,domain:'192.168.3.6',path:'/',httpOnly:true})
await p.goto('http://192.168.3.6:3080/',{waitUntil:'domcontentloaded'})
await p.waitForSelector('[data-dsh-agnes-studio-entry]',{timeout:120000})
await sleep(1500)
await p.click('[data-dsh-agnes-studio-entry]')
await sleep(3500)
const pill=await p.evaluate(()=>document.querySelector('[data-ag-onboarding]')?.innerText||null)
console.log('pill:', pill)
await p.evaluate(()=>{const el=document.querySelector('[data-ag-onboarding] button'); if(el) el.click()})
await sleep(700)
await p.screenshot({path:'/root/DSH3(修改影视工具)/dsh-agnes-studio/screenshots/21-onboarding.png'})
console.log('errors', errs.slice(0,3))
await b.close()
