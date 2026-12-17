'use strict';
const {app,BrowserWindow,ipcMain,clipboard,shell,utilityProcess,dialog} = require('electron');
const fs=require('fs'),path=require('path');
const root=path.resolve(__dirname,'..');
const dataDir=process.env.OCS_DESKTOP_DATA_DIR || (process.env.PORTABLE_EXECUTABLE_DIR ? path.join(process.env.PORTABLE_EXECUTABLE_DIR,'OCS-Data') : path.join(app.getPath('userData'),'OCS-Data'));
process.env.OCS_DATA_DIR=dataDir;
const bundledCodex=app.isPackaged ? path.join(process.resourcesPath,'codex','bin','codex.exe') : path.join(root,'runtime','codex','bin','codex.exe');
if(fs.existsSync(bundledCodex))process.env.OCS_CODEX_BINARY=bundledCodex;
fs.mkdirSync(dataDir,{recursive:true});
// 使用应用自己的 Chromium 配置目录，避免继承同名 Electron 的旧配置。
const browserProfile=path.join(dataDir,'browser-profile');fs.mkdirSync(browserProfile,{recursive:true});
app.setPath('userData',browserProfile);
const {loadConfig,DEFAULT_CONFIG}=require('../store');
const configPath=path.join(dataDir,'config.json');
let service=null,login=null,window=null,logs=[],busy=false,loginInfo=null;
function log(text){
 const config=loadConfig(configPath); const key=config.api.apiKey;
 text=String(text).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,''); if(key) text=text.split(key).join('[已隐藏密钥]');
 text=text.replace(/sk-[a-zA-Z0-9_-]{16,}/g,'[已隐藏密钥]');
 logs.push(...text.trim().split(/\r?\n/).filter(Boolean)); if(logs.length>800)logs=logs.slice(-800);
}
if(!fs.existsSync(configPath))fs.writeFileSync(configPath,JSON.stringify({...DEFAULT_CONFIG,api:{...DEFAULT_CONFIG.api,provider:'deepseek'},codex:{model:'',reasoningEffort:'low'}},null,2));
async function health(){const c=loadConfig(configPath);try{const r=await fetch(`http://127.0.0.1:${c.server.port}/health`,{signal:AbortSignal.timeout(1500)});return r.ok?await r.json():null;}catch{return null;}}
function writeConfig(c){const safe={...c};delete safe.__configPath;delete safe.__configExists;fs.writeFileSync(configPath+'.tmp',JSON.stringify(safe,null,2),{mode:0o600});fs.renameSync(configPath+'.tmp',configPath);}
async function start(){
 if(service)return {ok:true}; if(await health())throw new Error('该端口已有服务运行。请先关闭原命令行服务，避免重复启动。');
 const c=loadConfig(configPath);
 if(c.api.provider==='codex'){const s=await require('../codex-provider').status();if(!s.loggedIn)throw new Error('请先完成 Codex 的独立登录。');}
 service=utilityProcess.fork(path.join(root,'server.js'),['--config',configPath],{cwd:dataDir,env:{...process.env,OCS_DATA_DIR:dataDir},stdio:'pipe'});
 const child=service;child.stdout.on('data',d=>log(d));child.stderr.on('data',d=>log(d));
 child.on('exit',code=>{log(`服务已停止（${code}）`);if(service===child)service=null;});
 for(let i=0;i<30;i++){if(await health())return {ok:true};if(!service)break;await new Promise(r=>setTimeout(r,150));}
 if(service){service.kill();service=null;}throw new Error('服务启动失败，请查看日志。');
}
async function stop(){if(service){const child=service;service=null;await new Promise(resolve=>{const timer=setTimeout(()=>{child.kill();resolve();},2200);child.once('exit',()=>{clearTimeout(timer);resolve();});try{child.postMessage('shutdown');}catch{child.kill();clearTimeout(timer);resolve();}});}return {ok:true};}
function publicConfig(){const c=loadConfig(configPath);return {...c,api:{...c.api,model:c.api.provider==='codex'?(c.deepseekModel||'deepseek-flash'):c.api.model,apiKey:'',hasApiKey:!!c.api.apiKey},codex:{model:'',reasoningEffort:'low',...c.codex}};}
let codexStatusCache=null,codexStatusTime=0;
async function codexStatus(){if(codexStatusCache && Date.now()-codexStatusTime<60000)return codexStatusCache;
 try{codexStatusCache=await require('../codex-provider').status();}catch(e){codexStatusCache={installed:false,loggedIn:false,error:e.message};}codexStatusTime=Date.now();return codexStatusCache;}
const actions={
 async state(){const h=await health();return {running:!!h,owned:!!service,health:h,logs,config:publicConfig(),dataDir,codex:await codexStatus(),codexLogin:loginInfo};},
 async save(p){
  if(busy)throw new Error('正在保存，请稍后');busy=true;
  try{const c=loadConfig(configPath);p=p||{};const port=Number(p.server?.port??c.server.port);if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('端口应为 1024–65535 的整数');
   const provider=p.api?.provider||c.api.provider||'deepseek';if(!['deepseek','codex'].includes(provider))throw new Error('请选择有效的模型提供商');
   const api={...c.api,...p.api,provider};delete api.hasApiKey;if(!p.api?.apiKey)api.apiKey=c.api.apiKey;
   const u=new URL(api.baseUrl);if(u.protocol!=='https:' && !['localhost','127.0.0.1'].includes(u.hostname))throw new Error('远程接口地址应使用 HTTPS');
   const selectedModel=provider==='codex'?(p.codex?.model||c.codex?.model):api.model;
   if(!String(selectedModel||'').trim())throw new Error('请输入所选提供商的模型 ID');
   const next={...c,server:{...c.server,host:'127.0.0.1',port},api,codex:{...c.codex,...p.codex},cache:{...c.cache,enabled:p.cache?.enabled??c.cache.enabled}};
   next.deepseekModel=api.model;
   next.api.model=String(selectedModel).trim();
   const restart=!!service;if(restart)await stop();writeConfig(next);if(restart)await start();return {ok:true,config:publicConfig()};
  }finally{busy=false;}
 },
 start,stop,
 async test(){const c=loadConfig(configPath);if(c.api.provider!=='codex'&&!c.api.apiKey)throw new Error('请先填写并保存 API Key');if(c.api.provider==='codex'&&!(await codexStatus()).loggedIn)throw new Error('请先登录 Codex');const {answerQuestion}=require('../answerer');const r=await answerQuestion({...c,answer:{...c.answer,maxAttempts:1}}, {title:'1+1等于多少？',type:'single',options:'A. 1\nB. 2\nC. 3',images:[]},{info:log,warn:log});return {ok:r.ok,answer:r.answer,reason:r.error||r.reason};},
 async models(){const c=loadConfig(configPath);if(c.api.provider==='codex')return require('../codex-provider').models();
  if(!c.api.apiKey)throw new Error('请先保存 API Key');const u=new URL(c.api.baseUrl.replace(/\/+$/,'')+'/models');
  const r=await fetch(u,{headers:{Authorization:`Bearer ${c.api.apiKey}`},signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error(`模型列表请求失败 HTTP ${r.status}`);
  const j=await r.json();return {models:(j.data||[]).map(m=>({id:m.id,name:m.id}))};
 },
 async codexLogin(){
  if(login)return {ok:true,alreadyRunning:true,message:'登录已在进行，请使用下方显示的设备码完成验证。',login:loginInfo};
  const provider=require('../codex-provider');
  if(!loginInfo||!loginInfo.code)loginInfo={running:true,url:'',code:'',startedAt:Date.now()};
  else loginInfo={...loginInfo,running:true};
  const pending=provider.login(log,(auth)=>{loginInfo={...loginInfo,url:auth.url,code:auth.code};shell.openExternal(auth.url).catch(()=>{});});
  login=pending;
  pending.then(()=>{log('Codex 登录成功。');loginInfo={running:false,ok:true,finishedAt:Date.now()};},e=>{log('Codex 登录失败：'+e.message);loginInfo={running:false,ok:false,error:e.message,finishedAt:Date.now()};}).finally(()=>{login=null;codexStatusCache=null;}).catch(()=>{});
  return {ok:true,message:'登录流程已启动，正在获取设备码…'};
 },
 async codexOpenLogin(){if(!loginInfo||!loginInfo.url)throw new Error('尚未获取到登录链接，请稍等或重新点击登录 Codex');await shell.openExternal(loginInfo.url);return {ok:true};},
 async copyText(payload){const t=String(payload??'');if(t.length>4000)throw new Error('内容过长');clipboard.writeText(t);return {ok:true};},
 codexStatus,
 async copyConfig(){const c=loadConfig(configPath);const j=[{name:'OCS AI 桌面版',url:`http://127.0.0.1:${c.server.port}/ocs`,method:'post',type:'fetch',contentType:'json',data:{title:'${title}',options:'${options}',type:'${type}',images:{handler:'return (env)=>Array.isArray(env.images)?env.images:[]'}},handler:'return (res)=>(res&&res.answer)?[res.title,res.answer]:undefined'}];clipboard.writeText(JSON.stringify(j,null,2));return {ok:true};},
 async cache(){const c=loadConfig(configPath);const file=path.resolve(dataDir,c.cache.file);let entries={};if(fs.existsSync(file))entries=JSON.parse(fs.readFileSync(file,'utf8')).entries||{};return {entries:Object.entries(entries).map(([key,v])=>({key,title:v.title||'',answer:v.answer||'',savedAt:v.savedAt})),count:Object.keys(entries).length};},
 async clearCache(){if(service){const c=loadConfig(configPath);const r=await fetch(`http://127.0.0.1:${c.server.port}/cache/clear`,{method:'POST'});if(!r.ok)throw new Error('清理失败');}else {const c=loadConfig(configPath);const file=path.resolve(dataDir,c.cache.file);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({version:1,entries:{}}));}return {ok:true};},
 async openData(){await shell.openPath(dataDir);return {ok:true};}
};
if(!app.requestSingleInstanceLock()){app.quit();}else{
 app.on('second-instance',()=>{if(window){window.show();window.focus();}});
 app.whenReady().then(()=>{
  ipcMain.handle('desktop:invoke',async(event,action,payload)=>{if(!window||event.sender!==window.webContents)throw new Error('无效窗口');if(!Object.hasOwn(actions,action))throw new Error('未知操作');return actions[action](payload);});
  const devIcon=path.join(root,'build','icon.png');
  window=new BrowserWindow({width:1160,height:820,minWidth:900,minHeight:680,title:'OCS AI · 桌面答题助手',icon:fs.existsSync(devIcon)?devIcon:undefined,backgroundColor:'#f4f7fb',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',(e)=>e.preventDefault());window.loadFile(path.join(__dirname,'index.html'));window.setMenuBarVisibility(false);
  if(process.argv.includes('--smoke-test'))setTimeout(async()=>{try{
   const s=await actions.state();const result={ok:true,ui:!window.webContents.isLoading(),provider:s.config.api.provider};
   const image=await window.webContents.capturePage();fs.writeFileSync(path.join(dataDir,'smoke-ui.png'),image.toPNG());
   if(loadConfig(configPath).offline===true){
    await actions.save({api:{provider:'codex',model:'deepseek-flash'},codex:{model:'gpt-6.1-sol',reasoningEffort:'low'}});
    const switched=loadConfig(configPath);result.modelSwitch=switched.api.model==='gpt-6.1-sol'&&publicConfig().api.model==='deepseek-flash';
    await actions.save({api:{provider:'deepseek',model:'deepseek-flash'}});
    await start();const c=loadConfig(configPath);const r=await fetch(`http://127.0.0.1:${c.server.port}/ocs`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'桌面联调题',type:'single',options:'A. 测试\nB. 其他'})});const j=await r.json();result.relay=j.answer==='测试'&&j.title==='桌面联调题';await actions.copyConfig();result.clipboard=JSON.parse(clipboard.readText())[0].handler.includes('res.title');await stop();result.ok=result.ui&&result.relay&&result.clipboard&&result.modelSwitch;}
   fs.writeFileSync(path.join(dataDir,'smoke-result.json'),JSON.stringify(result));
  }catch(e){fs.writeFileSync(path.join(dataDir,'smoke-result.json'),JSON.stringify({ok:false,error:e.stack}));}app.quit();},4000);
 });
 app.on('window-all-closed',()=>app.quit());
 let quitting=false;
 app.on('before-quit',event=>{require('../codex-provider').cancelAll();if(service&&!quitting){event.preventDefault();quitting=true;stop().finally(()=>app.quit());}});
}
