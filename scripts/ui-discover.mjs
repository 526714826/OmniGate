import { spawn } from 'node:child_process';
import fs from 'node:fs';
const PORT=8921, MOCK_PORT=9221, DEBUG_PORT=9335;
const BASE='http://127.0.0.1:'+PORT;
const sleep=(n)=>new Promise(r=>setTimeout(r,n));
fs.mkdirSync('.tmp',{recursive:true});
const cfg='.tmp/discui.config.json';
fs.writeFileSync(cfg, JSON.stringify({settings:{auth:{enabled:false},cache:{enabled:false},ledger:{enabled:false,path:'.tmp/discui.db'},log:{requestBodies:false}},aliases:{},providers:{}},null,2));
const mock=spawn(process.execPath,['scripts/mock-run.mjs'],{cwd:process.cwd(),env:{...process.env,MOCK_PORT:String(MOCK_PORT)},stdio:'ignore'});
const srv=spawn(process.execPath,['src/server.mjs'],{cwd:process.cwd(),env:{...process.env,OMNIGATE_CONFIG:cfg,OMNIGATE_PORT:String(PORT)},stdio:'ignore'});
const BROWSERS=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(b=>fs.existsSync(b));
let browser, ws, exitCode=0; const res=[];
const ck=(n,ok,x)=>{res.push({n,ok:!!ok});console.log((ok?'  ok  ':'  FAIL')+' '+n+(x?'  '+x:''));};
function cdp(u){const w=new WebSocket(u);let q=0;const p=new Map();const ready=new Promise((r,j)=>{w.onopen=()=>r();w.onerror=()=>j(new Error('ws'))});
w.onmessage=(e)=>{let m;try{m=JSON.parse(e.data)}catch{return};if(m.id&&p.has(m.id)){const x=p.get(m.id);p.delete(m.id);m.error?x.j(new Error(m.error.message)):x.r(m.result);}};
return{ready,send(method,params){const id=++q;return new Promise((r,j)=>{p.set(id,{r,j});w.send(JSON.stringify({id,method,params:params||{}}));});},close(){try{w.close()}catch{}}};}
async function up(u,n=120){for(let i=0;i<n;i++){try{const r=await fetch(u);if(r.ok)return true}catch{}await sleep(100)}return false}
try{
  if(!await up('http://127.0.0.1:'+MOCK_PORT+'/__last')) throw new Error('mock 未起');
  if(!await up(BASE+'/health')) throw new Error('网关未起');
  if(!BROWSERS) throw new Error('无浏览器');
  const prof=process.cwd()+'/.tmp/discui-prof-'+process.pid;
  browser=spawn(BROWSERS,['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port='+DEBUG_PORT,'--user-data-dir='+prof,BASE+'/#providers'],{stdio:'ignore'});
  for(let i=0;i<120;i++){try{const r=await fetch('http://127.0.0.1:'+DEBUG_PORT+'/json/list');if(r.ok)break}catch{}await sleep(100)}
  const list=await(await fetch('http://127.0.0.1:'+DEBUG_PORT+'/json/list')).json();
  const page=list.filter(t=>t.type==='page')[0]; if(!page) throw new Error('无页面');
  const c=cdp(page.webSocketDebuggerUrl); await c.ready; await c.send('Runtime.enable');
  const ev=async(e)=>{const r=await c.send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result.value};
  const until=async(f,t=12000)=>{const end=Date.now()+t;while(Date.now()<end){try{if(await f())return true}catch{}await sleep(150)}return false};

  // 1. 打开 pfBox，填 Mock 地址与 Key
  await ev('(function(){pfBox.open=true;return true})()');
  await ev('(function(){pfId.value="mockgw";pfUrl.value="http://127.0.0.1:'+MOCK_PORT+'/openai";pfProto.value="openai";pfKey.value="test-key";return true})()');
  ck('pfBox 已展开且字段可填', await ev('pfBox.open && pfUrl.value.length>0'));

  // 2. 点「自动搜索可用模型」
  ck('存在自动搜索按钮', await ev('!!document.getElementById("pfDiscover")'));
  await ev('(function(){pfDiscover.click();return true})()');
  const pickOn = await until(()=>ev('pfPick.classList.contains("on") && pfPickList.querySelectorAll("input").length>0'));
  ck('自动搜索后出现勾选清单', pickOn);
  const snap = await ev('(function(){var ins=pfPickList.querySelectorAll("input");return {n:ins.length,vals:[].map.call(ins,function(x){return x.value}),title:pfPickTitle.textContent,disc:pfPickCount.textContent,sum:pfPickSummary.textContent}})()');
  ck('清单含 mock 两个模型', snap.n===2 && snap.vals.join(',').includes('free-gpt'), JSON.stringify(snap));
  ck('标题显示模型数量', /2/.test(snap.title), snap.title);
  ck('显示实测结论', /可用/.test(snap.disc||''), snap.disc);

  // 3. 勾选一个 + 应用
  await ev('(function(){var i=pfPickList.querySelectorAll("input");i[1].checked=true;i[1].parentNode.className="on";pfPickApply.click();return true})()');
  ck('勾选后填入模型框', await ev('pfModels.value==="free-gpt-2"'), await ev('pfModels.value'));
  ck('只勾一个时只填一个', (await ev('pfModels.value.split(",").length'))===1);

  // 4. 全选按钮
  await ev('(function(){pfPickAll.click();return true})()');
  ck('全选勾上全部', (await ev('pfPickList.querySelectorAll("input:checked").length'))===2);
  await ev('(function(){pfPickApply.click();return true})()');
  ck('全选后填入两个模型', (await ev('pfModels.value'))==='free-gpt, free-gpt-2', await ev('pfModels.value'));
  ck('汇总行显示已选 2 / 2', /2 \/ 2/.test(await ev('pfPickSummary.textContent')));

  // 5. 保存，验证真写盘
  await ev('(function(){pfKey.value="test-key";pfTest.checked=false;pfSave.click();return true})()');
  const saved = await until(()=>ev('document.getElementById("pfSave").textContent==="保存" && document.getElementById("pfId").value===""'));
  ck('保存后表单复位', saved);
  const pj = await(await fetch(BASE+'/admin/api/providers')).json();
  const p=(pj.providers||[]).find(x=>x.id==='mockgw')||{};
  ck('保存后模型按勾选写入', Array.isArray(p.models)&&p.models.length===2&&p.models.includes('free-gpt-2'), JSON.stringify(p.models));
  const disk=JSON.parse(fs.readFileSync(cfg,'utf8'));
  ck('配置文件真落盘', !!disk.providers.mockgw, JSON.stringify(Object.keys(disk.providers)));

  // 6. 无 Key 时的保护
  await ev('(function(){pfKey.value="";pfDiscover.click();return true})()');
  await sleep(800);
  console.log('  note  : 无 Key 时返回 =', JSON.stringify(await ev('pfDiscNote.textContent')));
  ck('无 Key 时不崩，给出提示', await ev('typeof pfDiscNote.textContent==="string" && pfDiscNote.textContent.length>0'));
  c.close();
}catch(e){console.error('FATAL',e);exitCode=2}
finally{
  if(browser)try{browser.kill()}catch{}
  try{srv.kill()}catch{};try{mock.kill()}catch{}
  await sleep(500);
  ['discui.db','discui.db-wal','discui.db-shm','discui.config.json'].forEach(f=>{try{fs.rmSync('.tmp/'+f,{force:true})}catch{}});
}
const bad=res.filter(x=>!x.ok);
console.log('\n'+'='.repeat(56));console.log('自动搜索模型 UI '+(res.length-bad.length)+' / '+res.length);
if(bad.length){console.log('失败：'+bad.map(x=>x.n).join('; '));exitCode=1}
process.exit(exitCode);
