'use strict';
// 仅复制 npm 安装的官方 Codex 发布文件；不读取任何用户配置或认证目录。
const fs=require('fs'),path=require('path');
const root=path.resolve(__dirname,'..');
const pkg=path.join(root,'node_modules','@openai','codex-win32-x64');
const vendor=path.join(pkg,'vendor','x86_64-pc-windows-msvc');
const dest=path.join(root,'runtime','codex');
if(!fs.existsSync(path.join(vendor,'bin','codex.exe')))throw new Error('请先 npm install 安装官方 Codex Windows 包');
fs.mkdirSync(dest,{recursive:true});fs.cpSync(vendor,dest,{recursive:true});
const licenses=path.join(dest,'licenses');fs.mkdirSync(licenses,{recursive:true});
for(const p of [path.join(root,'licenses','Codex-APACHE-2.0.txt'),path.join(pkg,'LICENSE'),path.join(root,'node_modules','@openai','codex','LICENSE')])if(fs.existsSync(p))fs.copyFileSync(p,path.join(licenses,'Codex-APACHE-2.0.txt'));
if(!fs.existsSync(path.join(licenses,'Codex-APACHE-2.0.txt')))throw new Error('Codex 分发包缺少许可证，请检查上游发布');
fs.copyFileSync(path.join(root,'licenses','Codex-NOTICE.txt'),path.join(licenses,'Codex-NOTICE.txt'));
console.log('官方 Codex runtime 已准备，未包含账户数据。');
