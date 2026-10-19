'use strict';
/**
 * diagnose.js —— 一键诊断「OCS 连接失败 / 404」
 * =====================================================================
 * 按顺序检查每一环，直接告诉你是哪一环断了：
 *   1. 配置读取（config.json 是否存在、端口、Key）
 *   2. 服务是否在监听（端口是否被占用 / 是否连得上）
 *   3. 服务各接口是否正常（含 GET /ocs 自查）
 *   4. OCS 那边应该填什么（把该复制的 URL 打出来）
 *   5. 服务最近收到的请求日志（能看到 OCS 到底发了什么）
 *
 * 运行：node diagnose.js
 */

const fs = require('fs');
const path = require('path');
const net = require('net');
const { loadConfig, isPlaceholderKey } = require('./store');

const argv = process.argv.slice(2);
function argValue(name) {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : null;
}

// OCS 调用 handler 时【只传一个参数】（源码：responseHandler(responseData)），
// 所以题目必须由服务端在响应里一并返回（title 字段），handler 里访问 env 会报
// "Cannot read properties of undefined (reading 'title')"。
const HANDLER = 'return (res) => (res && res.answer) ? [res.title, res.answer] : undefined';

let problems = [];
let notes = [];

function ok(msg) { console.log('  ✅ ' + msg); }
function bad(msg) { console.log('  ❌ ' + msg); problems.push(msg); }
function warn(msg) { console.log('  ⚠️  ' + msg); notes.push(msg); }
function info(msg) { console.log('     ' + msg); }
function section(t) {
  console.log('\n' + '─'.repeat(72));
  console.log(' ' + t);
  console.log('─'.repeat(72));
}

function tcpProbe(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(result);
    };
    sock.setTimeout(timeoutMs || 1500);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, host);
  });
}

async function httpProbe(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 6000);
  try {
    const r = await fetch(url, Object.assign({ signal: ctrl.signal }, options));
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 保留文本 */ }
    return { ok: true, status: r.status, text, json };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? '请求超时' : e.message };
  } finally {
    clearTimeout(timer);
  }
}

(async function main() {
  console.log('='.repeat(74));
  console.log(' OCS × DeepSeek 答题服务 —— 连接问题诊断');
  console.log('='.repeat(74));

  /* ---------- 1. 配置 ---------- */
  section('第 1 步 · 读取配置');

  let config;
  try {
    config = loadConfig();
  } catch (e) {
    bad('config.json 无法解析：' + e.message);
    console.log('\n  请修好 JSON 格式（常见问题：多逗号、中文引号、"//" 注释）后重新运行诊断。\n');
    process.exit(1);
  }

  info(`配置文件 : ${config.__configPath}`);
  info(`文件存在 : ${config.__configExists}`);
  info(`监听地址 : ${config.server.host}:${config.server.port}`);
  info(`模型     : ${config.api.model}`);

  if (!config.__configExists) {
    warn('config.json 不存在，正在使用默认值（未填 API Key 时也能连上，但不会作答）');
  }
  const keyOk = !isPlaceholderKey(config.api.apiKey);
  if (keyOk) {
    ok(`API Key 已填写（${config.api.apiKey.slice(0, 6)}…${config.api.apiKey.slice(-4)}）`);
  } else {
    warn('API Key 还没填 —— 服务能连上，但答题会返回空答案（OCS 显示"搜不到题目"）');
    info(`修好方法：编辑 ${config.__configPath}，把 "apiKey" 改成 sk- 开头的真实 Key，然后重启服务`);
  }

  const host = argValue('--host') || config.server.host || '127.0.0.1';
  const port = Number(argValue('--port') || config.server.port || 8788);

  /* ---------- 2. 端口 ---------- */
  section('第 2 步 · 服务是否在运行');

  const tcpOk = await tcpProbe(host, port, 1500);
  if (tcpOk) {
    ok(`端口 ${port} 有服务在监听（TCP 可连接）`);
  } else {
    bad(`端口 ${port} 连不上 —— 服务很可能没有启动`);
    info('解决方法：在项目目录双击 start.cmd，并保持那个窗口开着');
    console.log('\n' + '='.repeat(74));
    console.log(' 诊断结论：服务未运行，这是"连接失败"的直接原因。');
    console.log('='.repeat(74) + '\n');
    process.exit(1);
  }

  // 也测一下 localhost 这个写法（OCS 里可能写的是 localhost）
  const localhostOk = await tcpProbe('localhost', port, 1500);
  if (localhostOk) ok('localhost 也能连上（两种写法都可用）');
  else warn('localhost 解析异常，建议题库配置里统一写 127.0.0.1');

  /* ---------- 3. 接口 ---------- */
  section('第 3 步 · 服务接口是否正常');

  const health = await httpProbe(`http://${host}:${port}/health`);
  if (health.ok && health.status === 200 && health.json) {
    ok(`GET /health 正常（状态：${health.json.status}）`);
    if (health.json.message) info(health.json.message);
    if (health.json.stats) {
      info(`累计收到请求 ${health.json.stats.receivedRequests || 0} 次，答题 ${health.json.stats.totalRequests || 0} 次，缓存命中 ${health.json.stats.cacheHits || 0} 次`);
      if ((health.json.stats.receivedRequests || 0) === 0) {
        warn('服务启动后没有收到任何请求 —— 说明 OCS 那边根本没发出来（题库配置没生效）');
        info('请检查 OCS 面板 → 通用 → 全局设置 → 题库配置 是否真的保存成功了');
      }
    }
  } else {
    bad(`GET /health 异常：${health.error || 'HTTP ' + health.status}`);
    info('端口有服务但不响应本服务的接口，可能被别的程序占用了');
  }

  // 关键：POST /ocs（OCS 正常应该这样请求）
  const postResp = await httpProbe(`http://${host}:${port}/ocs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '诊断测试题：1+1=?', options: 'A. 1\nB. 2\nC. 3', type: 'single' }),
  });
  if (postResp.ok && postResp.status === 200 && postResp.json) {
    ok('POST /ocs 正常（HTTP 200）');
    info(`返回内容：answer=${JSON.stringify(postResp.json.answer)}${postResp.json.reason ? '  reason=' + postResp.json.reason : ''}`);
    if (postResp.json.answer) {
      ok('服务能正常产出答案 —— 服务端没有问题');
    } else {
      warn('服务返回了空答案（没有填 API Key 时会这样）');
    }
  } else {
    bad(`POST /ocs 异常：${postResp.error || 'HTTP ' + postResp.status}`);
  }

  // 关键：GET /ocs（旧版本会在这里返回 404，就是"连接失败"的常见原因）
  const getResp = await httpProbe(`http://${host}:${port}/ocs`);
  if (getResp.ok && getResp.status === 200) {
    ok('GET /ocs 正常（新版已支持；浏览器可直接打开它自查）');
  } else if (getResp.ok && getResp.status === 404) {
    bad('GET /ocs 返回 404 —— 你运行的是旧版 server.js！');
    info('这正是"连接失败 http 404"的典型原因：OCS 用 GET 请求时会打到 404');
    info('解决方法：关掉当前服务窗口，重新运行 start.cmd（代码已修复，需重启生效）');
  } else {
    warn(`GET /ocs 返回异常：${getResp.error || 'HTTP ' + getResp.status}`);
  }

  /* ---------- 4. OCS 侧 ---------- */
  section('第 4 步 · OCS 题库配置应该是这样');

  const expectUrl = `http://${host}:${port}/ocs`;
  console.log('  请打开 OCS 面板 → 通用 → 全局设置 → 题库配置，逐项核对：\n');
  console.log(`     url      必须是： ${expectUrl}`);
  console.log('     method   必须是： post');
  console.log('     type     必须是： fetch');
  console.log('     contentType 必须是： json');
  console.log('');
  console.log('  完整配置（直接整段替换）：\n');

  const template = [{
    name: 'DeepSeek 本地答题',
    homepage: 'https://api-docs.deepseek.com/',
    url: expectUrl,
    method: 'post',
    type: 'fetch',
    contentType: 'json',
    responseType: 'json',
    headers: {},
    data: {
      title: '${title}',
      options: '${options}',
      type: '${type}',
      images: { handler: 'return (env) => Array.isArray(env.images) ? env.images : []' },
    },
    handler: HANDLER,
  }];

// OCS 调用 handler 时只传一个参数（源码：responseHandler(responseData)），
// 所以题目由服务端在响应里一并返回（title 字段），handler 不能访问 env。
const HANDLER = 'return (res) => (res && res.answer) ? [res.title, res.answer] : undefined';

let problems = [];
let notes = [];  console.log(JSON.stringify(template, null, 2).split('\n').map((l) => '  ' + l).join('\n'));
  console.log('');

  console.log('  ⚠️  常见的 404 / 连接失败原因（按出现概率排序）：');
  console.log('     1) 服务是旧版代码没重启 —— 关掉服务窗口重新双击 start.cmd');
  console.log('     2) 题库配置里 method 写成了 "get"（应该写 "post"）');
  console.log('     3) url 端口与实际不一致（比如服务实际跑在 8789，配置里写 8788）');
  console.log('     4) 题库配置没有真正保存（粘贴后没点保存）');
  console.log('     5) 从微信/QQ 复制粘贴，符号被转成了表情，导致配置解析失败');
  console.log('     6) 跑着多个 OCS 浏览器，改的是另一个浏览器的配置');

  /* ---------- 5. 请求日志 ---------- */
  section('第 5 步 · 服务最近收到了什么请求');
  console.log('  这一步最关键：能直接看出 OCS 到底发了什么给你。\n');

  const logPath = path.join(__dirname, (config.logging && config.logging.dir) || 'data/logs', 'questions.log');
  if (fs.existsSync(logPath)) {
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
    info(`答题日志：${logPath}（共 ${lines.length} 条）`);
    for (const line of lines.slice(-3)) {
      try {
        const j = JSON.parse(line);
        console.log(`     [${j.ts}] ${j.type} | ${String(j.title || '').slice(0, 40)} | answer=${JSON.stringify(j.answer)}`);
      } catch { /* 跳过坏行 */ }
    }
  } else {
    info(`还没有答题日志（${logPath} 不存在）—— 说明服务从没成功收到过题目`);
  }

  console.log('\n  💡 最直接的排查方法：');
  console.log('     打开服务窗口（start.cmd 那个黑窗口），然后去 OCS 里点一次"开始答题"。');
  console.log('     新版服务会把每个请求都打印成：');
  console.log('         [11:15:04] ← POST /ocs  [UA: Mozilla/5.0 ...]');
  console.log('     • 如果这行完全没出现 → OCS 根本没发请求（题库配置的问题）');
  console.log('     • 如果出现的是 GET /ocs → 题库配置里 method 写错了');
  console.log('     • 如果出现的路径不是 /ocs → url 填错了');

  /* ---------- 总结 ---------- */
  console.log('\n' + '='.repeat(74));
  if (problems.length === 0) {
    console.log(' 诊断结论：服务端一切正常 ✅');
    console.log('='.repeat(74));
    if (notes.length) {
      console.log('\n 需要注意：');
      for (const n of notes) console.log('   • ' + n);
    }
    console.log('\n 如果 OCS 仍显示连接失败，请做这两件事：');
    console.log('   1) 把上面第 4 步的配置整段替换进 OCS（注意 method 必须是 post）');
    console.log('   2) 看服务窗口有没有打印 "← POST /ocs"，把打印内容发给我\n');
    process.exit(0);
  } else {
    console.log(` 诊断结论：发现 ${problems.length} 个问题 ❌`);
    console.log('='.repeat(74));
    console.log('\n 需要解决的问题：');
    for (const p of problems) console.log('   • ' + p);
    if (notes.length) {
      console.log('\n 另外注意：');
      for (const n of notes) console.log('   • ' + n);
    }
    console.log('');
    process.exit(1);
  }
})().catch((e) => {
  console.error('\n[诊断异常] ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
