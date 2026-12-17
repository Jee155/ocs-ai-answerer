'use strict';
/**
 * server.js —— OCS ↔ DeepSeek 本地中转服务（零依赖）
 * =====================================================================
 * 为什么需要它：
 *   OCS 的「题库配置」只能发 HTTP 请求。把 DeepSeek 的 Key 直接写进题库配置
 *   会暴露在浏览器里，且 DeepSeek 官方接口不允许浏览器跨域直连。
 *   所以由本服务在本地代理：OCS → 本服务 → DeepSeek → 本服务 → OCS。
 *
 * 接口：
 *   GET  /health          健康检查（浏览器直接打开就能看状态）
 *   GET  /stats           缓存与统计信息
 *   POST /ocs             答题主接口（OCS 题库配置指向这里）
 *   POST /search          在线搜题（可选，带 mode 参数）
 *   POST /cache/clear     清空缓存
 *
 * 启动：node server.js   （或双击 start.cmd）
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadConfig, isPlaceholderKey, AnswerCache, Logger } = require('./store');
const { answerQuestion, parseModelContent } = require('./answerer');
const OCS = require('./ocs-match');

/* ------------------------------ 启动参数 ------------------------------ */

const argv = process.argv.slice(2);
function argValue(name) {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : null;
}
const CONFIG_PATH = argValue('--config') || process.env.OCS_ANSWERER_CONFIG || null;

let config;
try {
  config = loadConfig(CONFIG_PATH);
} catch (e) {
  console.error('\n[致命错误] 配置加载失败：' + e.message + '\n');
  process.exit(1);
}

const cache = new AnswerCache(config);
const logger = new Logger(config);

/* ------------------------------ 统计 ------------------------------ */

const stats = {
  startedAt: new Date().toISOString(),
  totalRequests: 0,
  cacheHits: 0,
  answered: 0,
  unanswered: 0,
  errors: 0,
  imageQuestions: 0,
  totalPromptTokens: 0,
  totalCompletionTokens: 0,
  lastRequestAt: null,
  lastError: null,
};

/* ------------------------------ 工具函数 ------------------------------ */

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, x-ocs-token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(new Error(`请求体过大（超过 ${Math.round(limitBytes / 1024 / 1024)}MB），已拒绝`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseJsonBody(text) {
  if (!text || !text.trim()) return {};
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {
    // 兼容 application/x-www-form-urlencoded
    if (t.includes('=')) {
      const obj = {};
      for (const pair of t.split('&')) {
        const idx = pair.indexOf('=');
        if (idx === -1) continue;
        const k = decodeURIComponent(pair.slice(0, idx));
        const v = decodeURIComponent(pair.slice(idx + 1).replace(/\+/g, ' '));
        obj[k] = v;
      }
      return obj;
    }
    throw new Error('请求体不是合法 JSON');
  }
}

/** 从请求体中取出 OCS 环境参数，兼容多种字段命名 */
function pickEnv(body) {
  // 兼容 OCS 直接把 data 摊平写在 body 里
  const src = body && typeof body === 'object' && body.data && typeof body.data === 'object' ? body.data : body;
  const images = [];
  const rawImages = src.images || src.image || [];
  if (Array.isArray(rawImages)) {
    for (const im of rawImages) if (typeof im === 'string' && im.trim()) images.push(im.trim());
  } else if (typeof rawImages === 'string' && rawImages.trim()) {
    images.push(rawImages.trim());
  }
  return {
    title: String(src.title || src.question || src.q || ''),
    options: String(src.options || src.option || ''),
    type: String(src.type || 'unknown'),
    images,
    suggestion_title: String(src.suggestion_title || ''),
    mode: String(body.mode || src.mode || config.server.mode || 'answer'),
  };
}

function log(msg) {
  const t = new Date().toTimeString().slice(0, 8);
  console.log(`[${t}] ${msg}`);
}

/* ------------------------------ 答题核心 ------------------------------ */

/**
 * 离线模式用的假模型（仅测试）。
 * 让端到端联调完全不联网：走完 server → answerer → 自检 → 缓存 → 日志 全链路，
 * 又不消耗 API 额度、不产生 401 噪音。
 */
function makeOfflineModel() {
  return async function offlineCallModel(conf, env) {
    const t = String(env.type || '').toLowerCase();
    const opts = String(env.options || '').split('\n').map((s) => s.trim()).filter(Boolean);
    let answer = '';
    if (t === 'single' || t === 'multiple') {
      // 取第一个选项，并扒掉 "A. " 前缀（模拟模型返回原文）
      answer = opts.length > 0 ? opts[0].replace(/^[A-Za-z][.、）)\s]+/, '').trim() : '';
      if (t === 'multiple' && opts.length > 1) {
        answer = answer + '#' + opts[1].replace(/^[A-Za-z][.、）)\s]+/, '').trim();
      }
    } else if (t === 'judgement') {
      answer = opts.length > 0 ? opts[0].replace(/^[A-Za-z][.、）)\s]+/, '').trim() : '正确';
    } else if (t === 'completion') {
      const blanks = OCS.countBlankLines(env.options) || 1;
      answer = Array.from({ length: blanks }, (_, i) => `离线答案${i + 1}`).join('#');
    } else {
      answer = '离线答案';
    }
    return {
      answer,
      reason: '【离线模式】固定回答，未调用 API',
      parseMode: 'offline',
      rawContent: JSON.stringify({ answer, reason: '离线模式' }),
      reasoningContent: '',
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      model: 'offline',
      elapsedMs: 1,
    };
  };
}

const offlineModel = config.offline === true ? makeOfflineModel() : null;

async function handleAnswer(env) {
  const cacheKey = AnswerCache.keyOf({ ...env, type: `${config.api.provider || 'deepseek'}:${config.api.model}:${env.type}` });
  const isImageQ = env.images.length > 0;

  // 1. 查缓存
  const cached = cache.get(cacheKey);
  if (cached) {
    stats.cacheHits++;
    return {
      fromCache: true,
      cacheKey,
      answer: cached.answer,
      filled: cached.filled,
      reason: cached.reason,
      model: cached.model,
      verified: cached.verified,
    };
  }

  // 2. 调 DeepSeek（内部含自检与重问）
  const result = await answerQuestion(
    config,
    env,
    { info: log, warn: (m) => log('⚠️  ' + m) },
    offlineModel ? { callModel: offlineModel } : undefined
  );

  const usage = result.usage || {};
  if (usage.prompt_tokens) stats.totalPromptTokens += usage.prompt_tokens;
  if (usage.completion_tokens) stats.totalCompletionTokens += usage.completion_tokens;

  // 3. 只缓存「通过自检」的结果，避免把错误答案缓存下来
  if (result.ok) {
    cache.set(cacheKey, {
      answer: result.answer,
      filled: result.filled === undefined ? null : result.filled,
      reason: result.reason || '',
      model: result.model || '',
      verified: !result.unverified,
      type: env.type,
      title: env.title.slice(0, 200),
    });
  }

  return {
    fromCache: false,
    cacheKey,
    answer: result.answer,
    filled: result.filled,
    reason: result.reason,
    model: result.model,
    verified: !result.unverified,
    ok: result.ok,
    error: result.error,
    attempts: result.attempts,
    usage: result.usage,
    isImageQ,
  };
}

/* ------------------------------ 路由 ------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const route = url.pathname.replace(/\/+$/, '') || '/';

  // 请求级日志：任何到达本服务的请求都留痕，方便排查 OCS 到底发了什么
  stats.receivedRequests = (stats.receivedRequests || 0) + 1;
  const ua = String(req.headers['user-agent'] || '').slice(0, 40);
  log(`← ${req.method} ${url.pathname}${url.search ? url.search.slice(0, 60) : ''}${ua ? `  [UA: ${ua}]` : ''}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, x-ocs-token',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end();
    return;
  }

  // ---------- 健康检查 ----------
  if (route === '/health' && req.method === 'GET') {
    const keyOk = (config.api.provider === 'codex' || !isPlaceholderKey(config.api.apiKey));
    const offline = config.offline === true;
    sendJson(res, 200, {
      status: offline ? 'offline_mode' : (keyOk ? 'ready' : 'need_api_key'),
      message: offline
        ? '【离线模式】收到题目会返回固定答案，不会调用 DeepSeek（仅供测试）'
        : (keyOk
          ? '服务已就绪，可以把 OCS 题库配置指向本服务了'
          : `尚未填入有效的 DeepSeek API Key，请编辑 ${config.__configPath} 里的 api.apiKey`),
      offline,
      configPath: config.__configPath,
      configExists: config.__configExists,
      apiKeySet: keyOk,
      model: config.api.model,
      thinking: config.api.thinking === true ? 'enabled' : 'disabled(非思考模式)',
      endpoint: `http://${config.server.host}:${config.server.port}/ocs`,
      cache: cache.stats(),
      stats: Object.assign({}, stats, { uptimeSec: Math.round(process.uptime()) }),
    });
    return;
  }

  // ---------- 统计 ----------
  if (route === '/stats' && req.method === 'GET') {
    sendJson(res, 200, {
      stats: Object.assign({}, stats, { uptimeSec: Math.round(process.uptime()) }),
      cache: cache.stats(),
    });
    return;
  }

  // ---------- 清空缓存 ----------
  if (route === '/cache/clear' && req.method === 'POST') {
    cache.clear();
    sendJson(res, 200, { ok: true, message: '缓存已清空' });
    return;
  }

  // ---------- 答题主接口 ----------
  // 注意：这里同时接受 GET 和 POST。
  // 正常情况下 OCS 用 POST（只有 POST 才会传图片），但如果配置里 method 写错
  // 或粘贴时丢了字段，OCS 会用默认的 GET。此时若直接返回 404，OCS 只会显示
  // "题库连接失败"，非常难排查。所以这里统一处理，并在答复里说明情况。
  if (route === '/ocs' || route === '/search' || route === '/') {
    if (req.method !== 'POST' && req.method !== 'GET') {
      sendJson(res, 405, { error: `不支持的方法 ${req.method}`, hint: '请使用 POST' });
      return;
    }
    stats.totalRequests++;
    stats.lastRequestAt = new Date().toISOString();

    let env;
    try {
      if (req.method === 'GET') {
        // GET 请求：题目参数在 query 里
        env = pickEnv({
          title: url.searchParams.get('title') || '',
          options: url.searchParams.get('options') || '',
          type: url.searchParams.get('type') || 'unknown',
        });
        if (!env.title) {
          // 没有任何参数：多半是在浏览器地址栏直接打开了这个地址
          sendJson(res, 200, {
            status: 'ok',
            message: '本地址是 OCS 答题接口，服务运行正常。',
            usage: 'OCS 应该用 POST 请求它。你现在是用浏览器直接打开的，所以这里只能看到这个提示。',
            methodHint: '若 OCS 显示“题库连接失败”，请检查题库配置里的 "method" 是否为 "post"、url 是否为 ' + `http://${config.server.host}:${config.server.port}/ocs`,
            health: `http://${config.server.host}:${config.server.port}/health`,
          });
          return;
        }
      } else {
        const text = await readBody(req, 64 * 1024 * 1024); // 图片 base64 可能较大
        const body = parseJsonBody(text);
        env = pickEnv(body);
      }
    } catch (e) {
      stats.errors++;
      stats.lastError = e.message;
      logger.error('parse', e.message);
      sendJson(res, 400, { error: '请求体解析失败: ' + e.message });
      return;
    }

    if (req.method === 'GET' && !env.title) {
      sendJson(res, 200, { answer: '', reason: '题干为空，已跳过' });
      return;
    }

    if (!env.title && env.images.length === 0) {
      sendJson(res, 200, { answer: '', reason: '题干为空，已跳过' });
      return;
    }

    if (config.offline !== true && config.api.provider !== 'codex' && isPlaceholderKey(config.api.apiKey)) {
      stats.errors++;
      const msg = `尚未填入有效的 DeepSeek API Key，请编辑 ${config.__configPath}`;
      stats.lastError = msg;
      logger.error('config', msg, { title: env.title.slice(0, 100) });
      log('❌ ' + msg);
      // 注意：这里返回空答案而不是报错，避免 OCS 弹出大量错误
      sendJson(res, 200, { answer: '', reason: msg });
      return;
    }

    log(`收到题目[${env.type}]${env.images.length ? ` (含${env.images.length}张图)` : ''}: ${env.title.slice(0, 50)}`);
    if (env.images.length > 0) stats.imageQuestions++;

    try {
      if (env.mode === 'search') {
        // 在线搜题模式：只回原文，不调模型
        sendJson(res, 200, { answer: `（本地服务已连接，模型：${config.api.model}）`, reason: '搜索模式' });
        return;
      }

      const r = await handleAnswer(env);
      const savedImages = logger.saveImages(env, r.cacheKey);

      // 识别「多空答案可能被 OCS 挤进一个输入框」的情况。
      // 原因：OCS 对填空题的空数 = 页面上实际 textarea 的个数（源码 count("textarea")），
      // 而不是题干里的空位数。当它只找到 1 个 textarea 时，resolveCompletion 里
      // blankCount===1 的分支会把答案用空格拼成一个（如 "3V#1.5A" → "3V 1.5A"）。
      // 这是 OCS 客户端行为，服务端无法修正，但必须如实提示你手动确认。
      let blankJoinWarning = null;
      if (String(env.type).toLowerCase() === 'completion' && r.answer && String(r.answer).includes('#')) {
        const parts = OCS.splitAnswer(String(r.answer));
        if (parts.length > 1) {
          blankJoinWarning = `本题答案有 ${parts.length} 个空（${parts.join(' / ')}），`
            + '但 OCS 在页面上可能只识别到 1 个输入框，那样它会把答案用空格拼在一起填进第一个框。'
            + '请人工核对这道题，必要时手动分开填写。';
        }
      }

      logger.question({
        cacheKey: r.cacheKey,
        type: env.type,
        title: env.title,
        options: env.options,
        imageCount: env.images.length,
        imageFiles: savedImages,
        fromCache: r.fromCache,
        ok: r.ok !== false,
        answer: r.answer,
        filled: r.filled,
        verified: r.verified,
        reason: r.reason,
        model: r.model,
        blankJoinWarning,
        usage: r.usage,
        attempts: r.attempts ? r.attempts.map((a) => ({
          attempt: a.attempt,
          modelAnswer: a.modelAnswer,
          verified: a.verified,
          verifyReason: a.verifyReason,
          error: a.error,
        })) : undefined,
      });

      // 低置信度单独记录：重问过才通过，或最终被放弃的题
      const attemptsCount = r.attempts ? r.attempts.length : 0;
      if (!r.fromCache && (attemptsCount > 1 || r.ok === false || blankJoinWarning)) {
        logger.lowConfidence({
          cacheKey: r.cacheKey,
          type: env.type,
          title: env.title,
          options: env.options,
          imageCount: env.images.length,
          answer: r.answer,
          filled: r.filled,
          verified: r.verified,
          attempts: attemptsCount,
          reason: r.ok === false ? (r.error || '未通过自检') : (r.reason || ''),
          firstTryAnswer: attemptsCount > 1 && r.attempts[0] ? r.attempts[0].modelAnswer : undefined,
          firstTryFailReason: attemptsCount > 1 && r.attempts[0] ? r.attempts[0].verifyReason : undefined,
          blankJoinWarning,
        });
      }

      if (r.fromCache) {
        log(`  ↳ 命中缓存: "${String(r.answer).slice(0, 40)}"`);
      } else if (r.ok || r.answer) {
        stats.answered++;
        log(`  ↳ 作答: "${String(r.answer).slice(0, 40)}"${r.filled ? ` → 将选中 ${JSON.stringify(r.filled).slice(0, 60)}` : ''}`);
      } else {
        stats.unanswered++;
        log(`  ↳ 放弃回填（${r.error || '未通过自检'}）`);
      }
      if (blankJoinWarning) log('  ⚠️  ' + blankJoinWarning);

      sendJson(res, 200, {
        // 关键：OCS 调用 handler 时只传响应数据这一个参数（源码：responseHandler(responseData)），
        // handler 内部拿不到 env，所以题目必须由服务端一并返回，供 handler 组装 [题, 答]。
        title: env.title,
        answer: r.answer || '',
        filled: r.filled === undefined ? null : r.filled,
        verified: r.verified === true,
        fromCache: r.fromCache === true,
        model: r.model || config.api.model,
        reason: r.reason || r.error || '',
        attempts: r.attempts ? r.attempts.length : 0,
        blankJoinWarning: blankJoinWarning || undefined,
      });
      return;
    } catch (e) {
      stats.errors++;
      stats.lastError = e.message;
      logger.error('answer', e.message, { title: env.title.slice(0, 200), type: env.type });
      log('❌ 答题异常: ' + e.message);
      sendJson(res, 200, { answer: '', reason: '本地服务异常: ' + e.message });
      return;
    }
  }

  // ---------- 404：给出诊断信息，而不是干巴巴的 404 ----------
  log(`❓ 无法处理该请求（${req.method} ${url.pathname}），已返回 404 诊断信息`);
  sendJson(res, 404, {
    error: '路径或方法不匹配，本服务无法处理这个请求',
    youRequested: { method: req.method, path: url.pathname },
    available: [
      `GET  http://${config.server.host}:${config.server.port}/health   查看服务状态`,
      `GET  http://${config.server.host}:${config.server.port}/stats    查看统计`,
      `POST http://${config.server.host}:${config.server.port}/ocs      OCS 题库配置应指向这里`,
    ],
    hint: 'OCS 题库配置里的 url 必须是 ' + `http://${config.server.host}:${config.server.port}/ocs` + '，method 必须是 "post"。',
  });
});

/* ------------------------------ 启动 ------------------------------ */

const host = config.server.host || '127.0.0.1';
// --port 可覆盖 config.json 里的端口（注意：换端口后 OCS 题库配置里的地址要同步改）
if (argValue('--port')) {
  const p = Number(argValue('--port'));
  if (Number.isInteger(p) && p > 0 && p < 65536) {
    config.server.port = p;
  } else {
    console.error(`[警告] --port 参数非法（${argValue('--port')}），继续使用配置里的端口`);
  }
}
const port = Number(config.server.port || 8788);
const keyOk = (config.api.provider === 'codex' || !isPlaceholderKey(config.api.apiKey));

server.listen(port, host, () => {
  const width = 74;
  const line = '='.repeat(width);
  console.log('\n' + line);
  console.log(' OCS AI 本地中转服务');
  console.log(line);
  console.log(` 监听地址   : http://${host}:${port}`);
  console.log(` 答题接口   : http://${host}:${port}/ocs      <-- OCS 题库配置填这个`);
  console.log(` 健康检查   : http://${host}:${port}/health    <-- 浏览器打开可看状态`);
  console.log(` 配置文件   : ${config.__configPath}${config.__configExists ? '' : '（不存在，正在用默认值）'}`);
  console.log(` 模型       : ${config.api.model}`);
  if (config.api.provider === 'codex') {
    console.log(' 提供商     : OpenAI Codex 订阅（独立 CLI 登录）');
  } else {
    console.log(` 思考模式   : ${config.api.thinking === true ? '开启（较慢较贵）' : '关闭（非思考模式，推荐）'}`);
    console.log(` JSON 输出   : ${config.api.jsonOutput === false ? '关闭' : '开启'}`);
  }
  console.log(` 答案自检   : ${config.answer.requireVerified === false ? '关闭' : '开启（不通过会重问一次）'}`);
  console.log(` 缓存       : ${cache.enabled ? `开启，已有 ${cache.stats().size} 条` : '关闭'}`);
  console.log(` 日志       : ${logger.enabled ? logger.dir : '关闭'}`);
  if (config.offline === true) {
    console.log(' ⚙️  离线模式已开启：不会调用任何模型，仅返回固定答案（测试用）');
  }
  console.log(line);
  if (!keyOk) {
    console.log(' ⚠️  尚未填入有效的 DeepSeek API Key！');
    console.log(`     请编辑：${config.__configPath}`);
    console.log('     把 "apiKey": "" 改成你的真实 Key，然后重启本服务。');
    console.log('     服务现在可以启动，但收到题目时不会作答（会返回空答案）。');
  } else if (config.api.provider === 'codex') {
    console.log(' ✅ Codex 订阅模式，服务就绪。');
  } else {
    console.log(' ✅ API Key 已配置，服务就绪。');
  }
  console.log(line);
  console.log(' 停止服务：按 Ctrl + C\n');
  log('服务已启动，等待 OCS 请求…');
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n[致命错误] 端口 ${port} 已被占用。`);
    console.error('  可能本服务已在运行（看托盘的 node 进程），或换一个端口：');
    console.error(`  1) 修改 config.json 里的 server.port`);
    console.error(`  2) 或启动时指定：node server.js --port ${port + 1}`);
    console.error('  注意：换端口后 OCS 题库配置里的地址也要同步改。\n');
    process.exit(1);
  }
  console.error('[致命错误] 服务启动失败：' + e.message);
  process.exit(1);
});

/* ------------------------------ 优雅退出 ------------------------------ */

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n收到 ${signal}，正在保存缓存与日志…`);
  try { cache.save(true); } catch { /* 忽略 */ }
  try { logger.flush(); } catch { /* 忽略 */ }
  server.close(() => {
    console.log('已安全退出。');
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}
// Electron utilityProcess 通过私有消息通道请求保存后退出。
if(process.parentPort)process.parentPort.on('message',({data})=>{if(data==='shutdown')shutdown('桌面停服');});
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (e) => {
  stats.errors++;
  stats.lastError = 'uncaught: ' + e.message;
  logger.error('uncaught', e.stack || e.message);
  console.error('[未捕获异常] ' + (e.stack || e.message));
});
process.on('unhandledRejection', (e) => {
  stats.errors++;
  stats.lastError = 'unhandledRejection: ' + (e && e.message ? e.message : String(e));
  logger.error('unhandledRejection', (e && e.stack) || String(e));
  console.error('[未处理的 Promise 拒绝] ' + ((e && e.stack) || String(e)));
});

// 定期落盘
const persistTimer = setInterval(() => { cache.save(false); logger.flush(); }, 30000);
if (persistTimer.unref) persistTimer.unref();
