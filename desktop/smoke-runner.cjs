'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process');
const root=path.resolve(__dirname,'..');
const nativeSandbox=process.argv.includes('--native-sandbox');
const packaged=process.argv.slice(2).find(a=>!a.startsWith('--'));
const dir=path.join(root,'.smoke-data',packaged?'packaged':'development');fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({offline:true,api:{provider:'deepseek',model:'deepseek-flash',apiKey:''},server:{host:'127.0.0.1',port:18789}}));
const result=path.join(dir,'smoke-result.json');if(fs.existsSync(result))fs.unlinkSync(result);
const env={...process.env,OCS_DESKTOP_DATA_DIR:dir};delete env.ELECTRON_RUN_AS_NODE;
const exe=packaged||path.join(root,'node_modules','electron','dist','electron.exe');
const args=packaged?['--smoke-test','--enable-logging=stderr','--disable-gpu','--no-sandbox']:[path.join(__dirname,'main.cjs'),'--smoke-test','--enable-logging=stderr','--disable-gpu','--no-sandbox'];
if(nativeSandbox){const i=args.indexOf('--no-sandbox');if(i>=0)args.splice(i,1);}
args.push('--user-data-dir='+path.join(dir,'browser-profile'));
const child=cp.spawn(exe,args,{cwd:root,env,stdio:['ignore','pipe','pipe']});
child.stdout.on('data',d=>process.stdout.write(d));child.stderr.on('data',d=>process.stderr.write(d));
const timer=setTimeout(()=>{console.error('Smoke test timeout');cp.spawnSync('taskkill',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'});process.exit(1);},90000);
child.on('error',e=>{clearTimeout(timer);console.error(e);process.exit(1);});
child.on('exit',code=>{clearTimeout(timer);if(!fs.existsSync(result)){console.error('No smoke result; exit',code);process.exit(1);}const j=JSON.parse(fs.readFileSync(result));console.log(j);process.exit(j.ok?0:1);});
