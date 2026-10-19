'use strict';
/**
 * gen-ocs-config.js —— 生成 OCS 题库配置 JSON
 * =====================================================================
 * 用法：
 *   node gen-ocs-config.js            使用 config.json 里的端口
 *   node gen-ocs-config.js --port 9000
 *   node gen-ocs-config.js --url http://127.0.0.1:8788/ocs
 *   node gen-ocs-config.js --simple   生成极简版（不含 data 字段）
 *
 * 输出的 JSON 直接整段复制到 OCS 面板：
 *   通用 → 全局设置 → 题库配置
 */

const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./store');

const argv = process.argv.slice(2);
function argValue(name) {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : null;
}

let config;
try {
  config = loadConfig(argValue('--config'));
} catch {
  config = loadConfig(path.join(__dirname, 'config.example.json'));
}

const port = argValue('--port') || config.server.port || 8788;
const url = argValue('--url') || `http://127.0.0.1:${port}/ocs`;
const simple = argv.includes('--simple');

/**
 * handler 说明（关键，务必理解 —— 这里曾经出过一个真实的坑）：
 *
 *   OCS 用 Function(handler)() 构造这个函数，然后【只传一个参数】调用它：
 *       const info = responseHandler(responseData);        // 源码原样，只有 1 个参数！
 *
 *   所以 handler 里【拿不到 env】，写 (res, env) 会让 env 变成 undefined，
 *   一旦访问 env.title 就会报 "Cannot read properties of undefined (reading 'title')"。
 *
 *   正确做法：让服务端把题目一起返回（本服务已在响应里带 title 字段），
 *   handler 只需一个参数即可组装 [题, 答]。
 *
 *   返回 [题目, 答案] 表示"搜到了"；返回 undefined 表示"没搜到（脚本不填）"。
 *   answer 为空时必须返回 undefined，否则 OCS 会把空答案当成有效结果。
 */
const handler = "return (res) => (res && res.answer) ? [res.title, res.answer] : undefined";

const wrappers = [
  {
    name: 'DeepSeek 本地答题',
    homepage: 'https://api-docs.deepseek.com/',
    url,
    method: 'post',
    type: 'fetch',
    contentType: 'json',
    responseType: 'json',
    headers: {},
    data: {
      title: '${title}',
      options: '${options}',
      type: '${type}',
      images: {
        handler: 'return (env) => Array.isArray(env.images) ? env.images : []',
      },
    },
    handler,
  },
];

// 极简版：不带 data，让 OCS 把 env 直接发过来（部分版本更稳）
const simpleWrapper = [
  {
    name: 'DeepSeek 本地答题',
    homepage: 'https://api-docs.deepseek.com/',
    url,
    method: 'post',
    type: 'fetch',
    contentType: 'json',
    responseType: 'json',
    headers: {},
    handler,
  },
];

const out = simple ? simpleWrapper : wrappers;
const json = JSON.stringify(out, null, 2);

console.log('='.repeat(74));
console.log(' OCS 题库配置（复制下面整段 JSON）');
console.log('='.repeat(74));
console.log(json);
console.log('='.repeat(74));
console.log(` 接口地址 : ${url}`);
console.log(` 模型     : ${config.api.model}`);
console.log(` 版本     : ${simple ? '极简版（无 data 字段）' : '标准版（显式映射字段）'}`);
console.log('='.repeat(74));
console.log('\n填写位置：OCS 面板 → 通用 → 全局设置 → 题库配置');
console.log('提示：若图片题搜不到，请确认已开启「图片题优化」并重启自动答题。');
console.log('提示：换过端口后，上面的 url 和 OCS 里的配置都要同步修改。\n');

// 同时落盘一份，方便复制
const outFile = path.join(__dirname, simple ? 'ocs-config.simple.json' : 'ocs-config.json');
try {
  fs.writeFileSync(outFile, json, 'utf8');
  console.log(`已同时保存到文件：${outFile}\n`);
} catch (e) {
  console.log(`[警告] 写入 ${outFile} 失败：${e.message}\n`);
}
