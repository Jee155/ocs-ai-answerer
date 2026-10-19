'use strict';
/**
 * selftest.js —— 端到端离线联调（不需要 API Key）
 * =====================================================================
 * 这个脚本做四件事：
 *   1. 自动生成一份「假 Key」测试配置
 *   2. 用测试端口启动 server.js（子进程）
 *   3. 模拟 OCS 客户端，按真实题库配置的写法发 POST 请求
 *   4. 校验响应格式是否满足 OCS 的 handler 契约
 *
 * 为什么重要：OCS 的 handler 通过 Function(...)() 动态构造，
 * 只有「真的发一次请求 + 跑一次 handler」才能证明配置可用且不报错。
 *
 * 运行：node selftest.js
 */

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = __dirname;
const TEST_PORT = 18788; // 与生产端口错开，避免冲突
const TEST_CONFIG = path.join(ROOT, 'data', 'selftest.config.json');

let pass = 0;
let fail = 0;
const failures = [];

function check(label, cond, detail) {
  if (cond) {
    pass++;
    console.log(`  ✅ ${label}`);
  } else {
    fail++;
    failures.push({ label, detail: detail === undefined ? '' : String(detail) });
    console.log(`  ❌ ${label}${detail !== undefined ? '  → ' + detail : ''}`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/* ---------------------- 1. 准备测试配置 ---------------------- */

function writeTestConfig() {
  fs.mkdirSync(path.dirname(TEST_CONFIG), { recursive: true });
  const cfg = {
    _说明: '本文件由 selftest.js 自动生成，用于离线联调，可随时删除',
    server: { host: '127.0.0.1', port: TEST_PORT },
    api: {
      baseUrl: 'https://api.deepseek.com',
      // 故意使用假 Key：我们只验证链路与格式，不真的调模型
      apiKey: 'sk-SELFTEST-FAKE-KEY-0123456789abcdef',
      model: 'deepseek-flash',
      thinking: false,
      jsonOutput: true,
      maxTokens: 1024,
      timeoutMs: 5000,
    },
    answer: { maxAttempts: 2, requireVerified: true },
    offline: true, // 关键：完全不联网，不消耗额度，也不产生 401 噪音
    cache: { enabled: true, file: 'data/selftest.cache.json', ttlHours: 1 },
    logging: { enabled: true, dir: 'data/selftest-logs', logQuestions: true, saveImages: false },
  };
  fs.writeFileSync(TEST_CONFIG, JSON.stringify(cfg, null, 2), 'utf8');
}

/* ---------------------- 2. 启动服务 ---------------------- */

function startServer() {
  const child = spawn(process.execPath, ['server.js', '--config', TEST_CONFIG], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, { NODE_NO_WARNINGS: '1' }),
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d.toString(); });
  child.stderr.on('data', (d) => { output += d.toString(); });
  return { child, getOutput: () => output };
}

async function waitForHealth(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${TEST_PORT}/health`);
      if (r.ok) return await r.json();
    } catch { /* 还没起来 */ }
    await sleep(200);
  }
  return null;
}

/* ---------------------- 3. HTTP 辅助 ---------------------- */

async function postJson(pathname, body) {
  const r = await fetch(`http://127.0.0.1:${TEST_PORT}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 保留原文 */ }
  return { status: r.status, text, json };
}

/** 模拟 OCS 真正执行题库配置里的 handler */
function runOcsHandler(handlerSource, responseData, env) {
  const fn = Function(handlerSource)();
  return fn(responseData, env);
}

/* ---------------------- 主流程 ---------------------- */

(async function main() {
  console.log('='.repeat(74));
  console.log(' 端到端离线联调（模拟 OCS 客户端，不需要真实 API Key）');
  console.log('='.repeat(74));

  console.log('\n[1/6] 生成测试配置');
  writeTestConfig();
  console.log(`  ✅ 已写入 ${TEST_CONFIG}（假 Key，仅用于链路验证）`);

  console.log('\n[2/6] 启动服务');
  const { child, getOutput } = startServer();
  let health = await waitForHealth(15000);
  if (!health) {
    console.log('  ❌ 服务启动失败，输出如下：');
    console.log(getOutput());
    try { child.kill(); } catch { /* 忽略 */ }
    process.exit(1);
  }
  console.log(`  ✅ 服务已启动，健康状态: ${health.status}`);
  console.log(`  ✅ 上报的接口地址: ${health.endpoint}`);
  check('服务报告处于离线模式', health.offline === true && health.status === 'offline_mode', JSON.stringify(health.status));
  check('模型名为 deepseek-flash', health.model === 'deepseek-flash', health.model);
  check('思考模式为关闭', /disabled/.test(health.thinking), health.thinking);

  console.log('\n[3/8] OCS 题库配置契约测试（扁平 body，模拟 data 展开）');
  const flatResp = await postJson('/ocs', {
    title: '中国首都是哪里？',
    options: 'A. 北京\nB. 上海\nC. 广州\nD. 深圳',
    type: 'single',
  });
  check('HTTP 200', flatResp.status === 200, flatResp.status);
  check('返回 JSON 可解析', !!flatResp.json, flatResp.text.slice(0, 120));
  check('存在 answer 字段', flatResp.json && 'answer' in flatResp.json, JSON.stringify(flatResp.json));
  // 离线模式会返回第一个选项的原文，这里顺便验证整条链路真的产出了答案
  check('离线模式下真的产出了答案', flatResp.json && flatResp.json.answer === '北京', JSON.stringify(flatResp.json && flatResp.json.answer));
  check('答案通过自检（verified）', flatResp.json && flatResp.json.verified === true, JSON.stringify(flatResp.json && flatResp.json.verified));
  check('自检给出将选中的选项', Array.isArray(flatResp.json && flatResp.json.filled) ? flatResp.json.filled[0] === 'A. 北京' : flatResp.json.filled === 'A. 北京', JSON.stringify(flatResp.json && flatResp.json.filled));

  console.log('\n[4/8] 嵌套 body 兼容测试（模拟 data 字段包裹）');
  const nestedResp = await postJson('/ocs', {
    data: {
      title: '1+1=?',
      options: 'A. 1\nB. 2\nC. 3\nD. 4',
      type: 'single',
    },
  });
  check('嵌套 data 也能解析', nestedResp.status === 200 && !!nestedResp.json, nestedResp.text.slice(0, 120));
  check('嵌套 body 也产出正确答案', nestedResp.json && nestedResp.json.answer === '1', JSON.stringify(nestedResp.json && nestedResp.json.answer));

  console.log('\n[5/8] 图片题链路测试（验证 base64 图片不被打断）');
  // 1x1 透明 PNG
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const imgResp = await postJson('/ocs', {
    title: '看图回答问题 [图片1]',
    options: 'A. 甲\nB. 乙',
    type: 'single',
    images: [tinyPng],
  });
  check('含图片的请求返回 200', imgResp.status === 200, imgResp.status);
  check('含图片的请求返回 JSON', !!imgResp.json, imgResp.text.slice(0, 120));

  const health2 = await (await fetch(`http://127.0.0.1:${TEST_PORT}/health`)).json();
  check('服务统计到 1 道图片题', health2.stats.imageQuestions === 1, JSON.stringify(health2.stats.imageQuestions));
  check('服务统计到 3 次请求', health2.stats.totalRequests === 3, JSON.stringify(health2.stats.totalRequests));

  console.log('\n[6/8] 模拟 OCS 的 handler 执行（关键契约验证，用真实响应）');
  // ============================================================================
  // 这一节是踩过真实坑之后重写的。
  // 曾经犯的错：配置里的 handler 写成 (res, env) => [env.title, res.answer]，
  // 但 OCS 源码是 responseHandler(responseData) —— 【只传 1 个参数】！
  // 于是 env 为 undefined，OCS 报 "Cannot read properties of undefined (reading 'title')"。
  // 之前测试用编造的响应调用 handler，所以没测出来。现在改为：
  //   1. 从 【真实生成的 ocs-config.json】 里读出 handler（而不是手写）
  //   2. 严格按 OCS 的方式【只传 1 个参数】调用
  //   3. 额外断言旧写法一定会抛错，防止再退化
  // ============================================================================
  const cfgPath = path.join(ROOT, 'ocs-config.json');
  let cfgHandler = null;
  let cfgTemplate = null;
  try {
    const generated = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfgTemplate = generated;
    cfgHandler = generated[0].handler;
  } catch (e) {
    check('能读取生成的 ocs-config.json', false, e.message + '（请先运行 node gen-ocs-config.js）');
  }

  if (cfgHandler) {
    check('生成的 handler 不含 env 参数（OCS 只传 1 个参数）', !/\benv\b/.test(cfgHandler), cfgHandler);
    check('生成的 handler 引用了响应里的 title 字段', /res\.title/.test(cfgHandler), cfgHandler);

    // 用服务真实返回的响应，按 OCS 的方式只传 1 个参数调用
    const realResponse = flatResp.json;
    check('服务响应里带上了 title（handler 取题的来源）', !!realResponse && realResponse.title === '中国首都是哪里？', JSON.stringify(realResponse && realResponse.title));

    let handlerResult;
    try {
      handlerResult = runOcsHandler(cfgHandler, realResponse);
      check('生成的 handler 可被 Function() 构造并执行', true);
      check('handler 返回 [题目, 答案] 二维结构', Array.isArray(handlerResult) && handlerResult.length === 2, JSON.stringify(handlerResult));
      check('handler 返回的题目正确', handlerResult[0] === '中国首都是哪里？', handlerResult[0]);
      check('handler 返回的答案正确', handlerResult[1] === '北京', handlerResult[1]);
    } catch (e) {
      check('生成的 handler 可被 Function() 构造并执行', false, e.message);
    }

    // 空答案时必须返回 undefined，否则 OCS 会把空答案当成有效结果
    const emptyResult = runOcsHandler(cfgHandler, { title: '某题', answer: '' });
    check('空答案时 handler 返回 undefined（脚本不会误填）', emptyResult === undefined, JSON.stringify(emptyResult));

    // 反向断言：旧的双参数写法在 OCS 的单参数调用下必定抛错 —— 这正是用户遇到的故障
    // （统一放在下面 arity 断言处，用严格单参数调用复现，避免重复）

    // 反向断言：OCS 确实只传 1 个参数。
    // 必须直接按 OCS 的方式调用（Function(handler)() 之后只喂一个参数），
    // 不能用 runOcsHandler，因为它会把 responseData 作为第 2 个参数传进去。
    const arityProbe = 'return function(res){ return [arguments.length, res && res.title]; }';
    const probeFn = Function(arityProbe)();
    const probeResult = probeFn(realResponse); // ← 严格只传 1 个参数，等同 OCS
    check('OCS 调用 handler 时只传 1 个参数（本测试即按此方式调用）',
      probeResult[0] === 1, '实测收到 ' + probeResult[0] + ' 个参数');
    check('单参数调用下能取到题目', probeResult[1] === '中国首都是哪里？', String(probeResult[1]));

    // 反向断言：若只传 1 个参数，旧的双参数写法必定抛错（复现用户故障）
    const BUGGY2 = 'return (res, env) => (res && res.answer) ? [env.title, res.answer] : undefined';
    const buggyFn = Function(BUGGY2)();
    let buggyThrew2 = false;
    let buggyMessage2 = '';
    try {
      buggyFn(realResponse); // ← 只传 1 个参数
    } catch (e) {
      buggyThrew2 = true;
      buggyMessage2 = e.message;
    }
    check('旧写法 (res, env) 在单参数调用下确实抛错（复现用户故障）',
      buggyThrew2 && /title/.test(buggyMessage2), buggyMessage2 || '竟然没抛错');

    // 验证配置模板的必要字段齐全（method 必须是 post，否则图片题不传图）
    check('配置模板 method 为 post（图片题依赖）', cfgTemplate[0].method === 'post', cfgTemplate[0].method);
    check('配置模板 type 为 fetch', cfgTemplate[0].type === 'fetch', cfgTemplate[0].type);
    check('配置模板 contentType 为 json', cfgTemplate[0].contentType === 'json', cfgTemplate[0].contentType);
  }

  // 缓存：同样的题再问一次，必须命中缓存
  const repeatResp = await postJson('/ocs', {
    title: '中国首都是哪里？',
    options: 'A. 北京\nB. 上海\nC. 广州\nD. 深圳',
    type: 'single',
  });
  check('重复题目命中缓存', repeatResp.json && repeatResp.json.fromCache === true, JSON.stringify(repeatResp.json && repeatResp.json.fromCache));
  check('缓存返回的答案仍然正确', repeatResp.json && repeatResp.json.answer === '北京', JSON.stringify(repeatResp.json && repeatResp.json.answer));

  console.log('\n[7/8] 答案回填链路（直接调用 answerQuestion，覆盖真实代码路径）');
  // 这一段非常重要：用假 Key 时 HTTP 会提前返回，会绕过「答案解析 → 规整 → 自检 → 回填」逻辑。
  // 这里直接注入一个假的 model 响应，把整条路径跑通。
  const answerer = require('./answerer');
  const fakeModelReply = (payload) => ({
    answer: payload,
    reason: '模拟模型回复',
    parseMode: 'json',
    rawContent: JSON.stringify({ answer: payload, reason: '模拟' }),
    reasoningContent: '',
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    model: 'deepseek-flash',
    elapsedMs: 123,
  });

  const storage = require('./store');
  const testCfg = storage.loadConfig(TEST_CONFIG);

  let modelCallCount = 0;
  async function simulateModelSays(says, env) {
    modelCallCount = 0;
    const injected = async () => {
      modelCallCount++;
      return typeof says === 'function' ? says(modelCallCount) : fakeModelReply(says);
    };
    return answerer.answerQuestion(testCfg, env, { info() {}, warn() {} }, { callModel: injected });
  }

  // (a) 单选题：模型返回选项原文
  let r = await simulateModelSays('北京', { title: '中国首都是哪里？', options: 'A. 北京\nB. 上海\nC. 广州', type: 'single' });
  check('单选：答案被回填', r.ok === true && r.answer === '北京', JSON.stringify(r.answer));
  check('单选：自检通过并给出将选中的选项', r.filled === 'A. 北京', JSON.stringify(r.filled));

  // (b) 关键回归：模型返回字母（错误做法）→ 必须触发重问，而不是把字母填进去
  r = await simulateModelSays((n) => {
    // 第一次故意返回字母 C，第二次返回正确答案
    return fakeModelReply(n === 1 ? 'C' : '广州');
  }, { title: '中国首都是哪里？', options: 'A. 北京\nB. 上海\nC. 广州', type: 'single' });
  check('单选：返回字母时会自动重问（调用 2 次）', modelCallCount === 2, '调用次数=' + modelCallCount);
  check('单选：重问后拿到正确答案', r.answer === '广州' && r.filled === 'C. 广州', `answer=${r.answer} filled=${r.filled}`);
  check('单选：最终答案不是字母', r.answer !== 'C', r.answer);

  // (c) 一直返回字母 → 最终放弃回填（宁可漏答也不填错）
  r = await simulateModelSays(() => fakeModelReply('C'),
    { title: '中国首都是哪里？', options: 'A. 北京\nB. 上海\nC. 广州', type: 'single' });
  check('单选：始终不合法时放弃回填', r.ok === false && r.answer === '', `ok=${r.ok} answer=${JSON.stringify(r.answer)}`);
  check('单选：放弃时确实重试了 maxAttempts 次', modelCallCount === 2, '调用次数=' + modelCallCount);

  // (d) 多选题
  r = await simulateModelSays('苹果#橘子', { title: '选出水果', options: 'A. 苹果\nB. 桌子\nC. 橘子\nD. 石头', type: 'multiple' });
  check('多选：答案正确回填', r.ok === true && r.answer === '苹果#橘子', JSON.stringify(r.answer));
  check('多选：自检识别出 2 项', Array.isArray(r.filled) && r.filled.length === 2, JSON.stringify(r.filled));

  // (e) 多选题：模型返回数组 → 应被规整成 # 连接
  r = await simulateModelSays(['苹果', '橘子'], { title: '选出水果', options: 'A. 苹果\nB. 桌子\nC. 橘子\nD. 石头', type: 'multiple' });
  check('多选：数组答案被规整为 # 连接', r.answer === '苹果#橘子', JSON.stringify(r.answer));

  // (f) 判断题
  r = await simulateModelSays('正确', { title: '地球是圆的', options: '正确\n错误', type: 'judgement' });
  check('判断：答案正确回填', r.ok === true && r.answer === '正确', JSON.stringify(r.answer));

  // (g) 判断题：模型返回 true → 规整成 正确
  r = await simulateModelSays('true', { title: '地球是圆的', options: '正确\n错误', type: 'judgement' });
  check('判断：true 被规整为 正确', r.answer === '正确', JSON.stringify(r.answer));

  // (h) 填空题：三空
  r = await simulateModelSays('甲#乙#丙', { title: '依次填写（ ）（ ）（ ）', options: '\n\n', type: 'completion' });
  check('填空：三空答案回填', r.ok === true && r.answer === '甲#乙#丙', JSON.stringify(r.answer));
  check('填空：自检识别出 3 空', Array.isArray(r.filled) && r.filled.length === 3, JSON.stringify(r.filled));

  // (i) 填空题：空数不符 → 放弃回填
  r = await simulateModelSays('甲#乙', { title: '依次填写（ ）（ ）（ ）', options: '\n\n', type: 'completion' });
  check('填空：空数不符时放弃回填', r.ok === false && r.answer === '', `ok=${r.ok} answer=${JSON.stringify(r.answer)}`);

  // (j) 模型明确说不知道 → 空答案但不算失败（不填）
  r = await simulateModelSays('', { title: '某道无法判断的题', options: 'A. 甲\nB. 乙', type: 'single' });
  check('模型答不出时返回空答案', r.answer === '', JSON.stringify(r.answer));

  // (k) 校验 Logger 图片保存方法没有被属性覆盖（曾出现的真实 bug）
  const loggerMod = require('./store');
  const lg = new loggerMod.Logger(testCfg);
  check('Logger.saveImages 仍是可调用函数', typeof lg.saveImages === 'function', typeof lg.saveImages);
  let saveOk = true;
  let savedNames = [];
  try {
    savedNames = lg.saveImages({ images: [tinyPng] }, 'abcdef1234');
  } catch (e) {
    saveOk = false;
    savedNames = e.message;
  }
  check('Logger.saveImages 可正常执行', saveOk, String(savedNames));
  lg.flush();

  console.log('\n[附加] 其它接口');
  const statsResp = await fetch(`http://127.0.0.1:${TEST_PORT}/stats`);
  check('/stats 可访问', statsResp.status === 200, statsResp.status);
  const clearResp = await postJson('/cache/clear', {});
  check('/cache/clear 可访问', clearResp.status === 200 && clearResp.json && clearResp.json.ok === true, clearResp.text.slice(0, 80));
  const notFound = await postJson('/no-such-route', {});
  check('未知路由返回 404', notFound.status === 404, notFound.status);
  check('404 响应带诊断信息', !!(notFound.json && notFound.json.youRequested && notFound.json.available), JSON.stringify(notFound.json).slice(0, 100));

  // 回归（对应真实的 404 故障）：浏览器直接打开 /ocs 用 GET，绝不能返回 404
  const getOcs = await fetch(`http://127.0.0.1:${TEST_PORT}/ocs`);
  check('GET /ocs 返回 200（用户浏览器自查用）', getOcs.status === 200, getOcs.status);
  const getOcsJson = await getOcs.json();
  check('GET /ocs 说明这是答题接口', !!(getOcsJson && getOcsJson.status === 'ok' && getOcsJson.methodHint), JSON.stringify(getOcsJson).slice(0, 120));

  // 回归：GET 带 query 参数也要能正常作答（OCS 若把 method 配成 get 也能用）
  const getAnswer = await fetch(`http://127.0.0.1:${TEST_PORT}/ocs?title=${encodeURIComponent('中国首都是哪里？')}&options=${encodeURIComponent('A. 北京\nB. 上海')}&type=single`);
  const getAnswerJson = await getAnswer.json();
  check('GET 带题目参数也能作答', getAnswer.status === 200 && getAnswerJson.answer === '北京', JSON.stringify(getAnswerJson.answer));

  // 回归：请求级日志计数
  const health3 = await (await fetch(`http://127.0.0.1:${TEST_PORT}/health`)).json();
  check('服务统计了收到的请求总数', (health3.stats.receivedRequests || 0) >= 6, JSON.stringify(health3.stats.receivedRequests));

  // 关闭服务
  console.log('\n[清理] 关闭测试服务');
  try {
    child.kill();
    await sleep(400);
  } catch { /* 忽略 */ }
  console.log('  ✅ 已关闭');

  // 汇总
  console.log('\n' + '='.repeat(74));
  console.log(` 联调汇总：通过 ${pass} 项，失败 ${fail} 项，共 ${pass + fail} 项`);
  console.log('='.repeat(74));
  if (fail > 0) {
    console.log('\n失败明细：');
    for (const f of failures) console.log(`  • ${f.label}${f.detail ? '  → ' + f.detail : ''}`);
    console.log('\n服务完整输出：');
    console.log(getOutput());
    process.exit(1);
  }
  console.log('\n✅ 端到端链路通畅，接口契约正确。');
  console.log('   下一步：把真实 API Key 填进 config.json，然后运行 verify-api.js 做真机测试。\n');
  process.exit(0);
})().catch((e) => {
  console.error('\n[联调异常] ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
