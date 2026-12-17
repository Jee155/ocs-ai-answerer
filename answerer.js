'use strict';
/**
 * answerer.js —— DeepSeek 调用 + OCS 答案自检（零依赖）
 * =====================================================================
 * 流程：
 *   1. 把 OCS 传过来的 env{title,options,type,images} 拼成提示词
 *   2. 调 DeepSeek 官方 /chat/completions（模型默认 deepseek-flash，支持图片）
 *   3. 用 ocs-match.js 模拟 OCS 的匹配过程自检答案
 *   4. 自检不通过 → 带着失败原因重问一次
 *   5. 仍不通过 → 返回空答案（宁可漏答，也不乱填）
 *
 * 重要事实（均经实测/官方文档核实）：
 *   - DeepSeek 老模型名 deepseek-chat / deepseek-reasoner 已于 2026-07-24 停止服务
 *   - 当前模型名：deepseek-flash（V4.1-Flash，支持图片）、deepseek-v4-pro（不支持图片）
 *   - 思考模式默认开启，必须显式传 thinking.type="disabled" 才能关闭
 *   - 思考模式下 temperature / presence_penalty / frequency_penalty 不生效
 *   - 图片用 image_url 的 data URL 传入，最多 1024 token/张
 */

const OCS = require('./ocs-match');

/* ------------------------------ 题型中文名 ------------------------------ */

const TYPE_CN = {
  single: '单选题',
  multiple: '多选题',
  judgement: '判断题',
  completion: '填空题',
  unknown: '未知题型',
};

/* ------------------------------ 提示词 ------------------------------ */

function buildSystemPrompt() {
  return [
    '你是一个网课答题助手。用户会给你一道题的题干、题型和选项，请你给出正确答案。',
    '',
    '【输出要求】必须只输出一个 json 对象，不要输出任何其他文字：',
    '{"answer": "答案", "reason": "一句话说明理由"}',
    '',
    '【answer 字段的填写规则 —— 极其重要，必须严格遵守】',
    '系统会用「包含匹配」校验你的答案，规则如下，违反会导致答案无法被采用：',
    '1. 单选题：answer 必须是【正确选项的原文】，必须与给出的选项文字完全一致，',
    '   不要改写、不要概括、不要添加序号字母、不要加引号。',
    '2. 多选题：answer 必须是所有【正确选项的原文】，按选项顺序用半角 # 连接，',
    '   例如：选项原文1#选项原文2。有几个正确选项就写几个，不要多也不要少。',
    '3. 判断题：answer 必须是【正确选项的原文】（例如选项里写的是"对"就填"对"，',
    '   写的是"正确"就填"正确"，写的是"T"就填"T"）。',
    '4. 填空题：answer 按每个空的顺序填写，多个空之间用半角 # 连接，',
    '   例如：第一空答案#第二空答案。不要添加序号，不要多写空。',
    '5. 如果题目配有图片，请仔细阅读图片中的题干与选项后再作答。',
    '6. 如果你确实无法判断，answer 填空字符串 ""，不要猜测、不要编造。',
    '',
    '再次强调：answer 里的选项文字必须与题目给出的选项【逐字一致】。',
  ].join('\n');
}

function buildUserPrompt(env) {
  const lines = [];
  const typeCn = TYPE_CN[String(env.type || 'unknown').toLowerCase()] || '未知题型';
  lines.push(`题型：${typeCn}`);
  lines.push(`题干：${env.title || '（空）'}`);

  const options = String(env.options || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (options.length > 0) {
    lines.push('选项：');
    options.forEach((o, i) => lines.push(`  ${i + 1}. ${o}`));
  } else if (String(env.type || '').toLowerCase() === 'completion') {
    const blankCount = guessBlankCount(env.title);
    lines.push(`选项：无（填空题，共 ${blankCount} 个空）`);
  } else {
    lines.push('选项：无');
  }

  const images = Array.isArray(env.images) ? env.images.filter(Boolean) : [];
  if (images.length > 0) {
    lines.push(`本题附带 ${images.length} 张图片，图片顺序与题干中 [图片N] 占位符对应。`);
  }
  if (env.suggestion_title && env.suggestion_title !== env.title) {
    lines.push(`（带图片占位符的题干：${env.suggestion_title}）`);
  }
  lines.push('');
  lines.push('请按 json 格式输出答案。');
  return lines.join('\n');
}

/** 从题干里的空位标记粗略推断填空数量，仅用于提示模型 */
function guessBlankCount(title) {
  const t = String(title || '');
  const patterns = [
    /_{2,}/g,          // ____
    /（\s*）/g,         // （ ）
    /\(\s*\)/g,        // ( )
    /【\s*】/g,
    /＿{2,}/g,
  ];
  let max = 0;
  for (const p of patterns) {
    const n = (t.match(p) || []).length;
    if (n > max) max = n;
  }
  return max > 0 ? max : 1;
}

/** 为填空题推断空数：优先用 OCS 传来的空行数，其次用题干里的空位标记 */
function inferBlankCount(env) {
  const t = String(env.type || '').toLowerCase();
  if (t !== 'completion') return undefined;
  const fromOptions = OCS.countBlankLines(env.options);
  if (fromOptions > 0) return fromOptions;
  return guessBlankCount(env.title);
}

/* ------------------------------ HTTP 请求 ------------------------------ */

function httpPostJson(urlString, headers, bodyObject, timeoutMs) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlString);
    } catch (e) {
      reject(new Error(`API 地址非法: ${urlString}`));
      return;
    }
    const payload = Buffer.from(JSON.stringify(bodyObject), 'utf8');
    const isHttps = url.protocol === 'https:';
    const mod = isHttps ? require('https') : require('http');

    const req = mod.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: Object.assign(
          {
            'Content-Type': 'application/json',
            'Content-Length': payload.length,
          },
          headers
        ),
      },
      (res) => {
        const chunks = [];let size=0;
        res.on('error',reject);
        res.on('data', (c) => {size+=c.length;if(size>4*1024*1024){req.destroy(new Error('模型响应超过 4MB'));return;}chunks.push(c);});
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, text });
        });
      }
    );

    // 硬截止时间：持续收到少量数据也不能无限延长 OCS 的等待时间。
    const timer = setTimeout(() => req.destroy(new Error(`请求超时（${timeoutMs}ms）`)), timeoutMs);
    req.on('close',()=>clearTimeout(timer));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

/* ------------------------------ 答案解析 ------------------------------ */

/** 从模型返回的 content 中尽力解析出 answer 字段 */
function parseModelContent(content) {
  if (!content || typeof content !== 'string') {
    return { answer: '', reason: '模型返回内容为空', parseMode: 'empty' };
  }
  const trimmed = content.trim();

  // 1. 直接 JSON.parse
  const tryParse = (s) => {
    try {
      const obj = JSON.parse(s);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const ans = obj.answer !== undefined ? obj.answer : obj['答案'];
        return {
          answer: ans === undefined || ans === null ? '' : String(ans),
          reason: String(obj.reason || obj['理由'] || ''),
          parseMode: 'json',
        };
      }
      if (Array.isArray(obj)) {
        return { answer: obj.map((x) => String(x)).join('#'), reason: '', parseMode: 'json-array' };
      }
    } catch {
      /* 忽略，继续尝试其他方式 */
    }
    return null;
  };

  let r = tryParse(trimmed);
  if (r) return r;

  // 2. 从文本中抠出第一个 {...}
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) {
    r = tryParse(trimmed.slice(start, end + 1));
    if (r) return r;
  }

  // 3. 去掉 markdown 代码围栏后再试
  const fenced = trimmed.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  if (fenced !== trimmed) {
    r = tryParse(fenced);
    if (r) return r;
  }

  // 4. 实在解析不了，把整段文本当答案（去掉可能的解释性换行）
  const firstLine = trimmed.split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
  return { answer: firstLine, reason: 'JSON 解析失败，退化为取首行', parseMode: 'raw' };
}

/* ------------------------------ 单次调用 ------------------------------ */

async function callDeepSeek(config, env, extraInstruction) {
  const api = config.api || {};
  const baseUrl = String(api.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const url = `${baseUrl}/chat/completions`;
  const model = api.model || 'deepseek-flash';

  const userText = buildUserPrompt(env) + (extraInstruction ? `\n\n【上一次回答未被采纳，请特别注意】\n${extraInstruction}` : '');

  const contentBlocks = [{ type: 'text', text: userText }];
  const images = Array.isArray(env.images) ? env.images.filter(Boolean) : [];
  for (const img of images) {
    if (typeof img !== 'string') continue;
    if (!/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(img)) continue;
    contentBlocks.push({
      type: 'image_url',
      image_url: { url: img, detail: api.imageDetail || 'original' },
    });
  }

  const body = {
    model,
    messages: [
      { role: 'system', content: buildSystemPrompt() },
      { role: 'user', content: images.length > 0 ? contentBlocks : userText },
    ],
    max_tokens: api.maxTokens || 1024,
    stream: false,
  };

  // 思考模式：默认开启，需显式关闭
  if (api.thinking === false) {
    body.thinking = { type: 'disabled' };
  } else if (api.thinking === true) {
    body.thinking = { type: 'enabled' };
    if (api.reasoningEffort) body.reasoning_effort = api.reasoningEffort;
  }
  // JSON 输出
  if (api.jsonOutput !== false) {
    body.response_format = { type: 'json_object' };
  }

  const startedAt = Date.now();
  const timeoutMs = Math.min(api.timeoutMs || 50000, 55000); // OCS 侧硬超时 60s，必须留余量
  const res = await httpPostJson(
    url,
    { Authorization: `Bearer ${api.apiKey || ''}` },
    body,
    timeoutMs
  );
  const elapsedMs = Date.now() - startedAt;

  if (!res.ok) {
    let msg = res.text;
    try {
      const j = JSON.parse(res.text);
      msg = (j.error && (j.error.message || j.error.type)) || res.text;
    } catch { /* 保持原文 */ }
    throw new Error(`DeepSeek 接口返回 ${res.status}: ${String(msg).slice(0, 300)}`);
  }

  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw new Error(`DeepSeek 返回的不是合法 JSON: ${res.text.slice(0, 200)}`);
  }

  const choice = data.choices && data.choices[0];
  const message = (choice && choice.message) || {};
  const parsed = parseModelContent(message.content);

  return {
    answer: parsed.answer,
    reason: parsed.reason,
    parseMode: parsed.parseMode,
    rawContent: message.content || '',
    reasoningContent: message.reasoning_content || '',
    usage: data.usage || null,
    model: data.model || model,
    elapsedMs,
  };
}

/* ------------------------------ 主入口（含自检与重问） ------------------------------ */

/**
 * @param {object} config  完整配置（见 config.example.json）
 * @param {object} env     OCS 传入的 {title, options, type, images, suggestion_title}
 * @param {object} [log]   可选日志回调 { info(msg), warn(msg) }
 * @param {object} [deps]  可选依赖注入（供测试用）：{ callModel }
 */
async function answerQuestion(config, env, log, deps) {
  const logger = log || { info() {}, warn() {} };
  const callModel = (deps && deps.callModel) || (config.api?.provider === 'codex'
    ? (conf, question, extra) => require('./codex-provider').callCodex(conf, question, extra)
    : callDeepSeek);
  const be = (config.answer || {});
  const maxAttempts = Math.max(1, Number(be.maxAttempts || 2));
  const requireVerified = be.requireVerified !== false;

  const attempts = [];
  let extraInstruction = '';
  let last = null;
  const deadline = Date.now() + 54000;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let call;
    try {
      const remaining = deadline-Date.now();
      if(remaining<1000)break;
      const attemptConfig={...config,api:{...config.api,timeoutMs:Math.min(config.api?.timeoutMs||50000,remaining)}};
      call = await callModel(attemptConfig, env, extraInstruction);
    } catch (e) {
      attempts.push({ attempt, error: e.message });
      logger.warn(`  第 ${attempt} 次调用失败: ${e.message}`);
      // 网络类错误直接重试
      if (attempt < maxAttempts) {
        await sleep(600 * attempt);
        continue;
      }
      return {
        ok: false,
        answer: '',
        attempts,
        error: e.message,
        usage: null,
        model: null,
      };
    }

    last = call;
    const rawAnswer = call.answer;
    const answer = OCS.normalizeAnswerForOCS(env.type, rawAnswer);
    const blankCount = inferBlankCount(env);
    const verdict = OCS.judgeAnswer({ type: env.type, title: env.title, options: env.options, answer, blankCount });

    attempts.push({
      attempt,
      modelAnswer: rawAnswer,
      normalized: answer,
      parseMode: call.parseMode,
      reason: call.reason,
      verified: verdict.ok,
      verifyReason: verdict.reason,
      filled: verdict.filled,
      usage: call.usage,
      elapsedMs: call.elapsedMs,
    });

    logger.info(
      `  第 ${attempt} 次: 模型答="${truncate(rawAnswer, 60)}" → 自检${verdict.ok ? '通过' : '不通过'}（${verdict.reason}）`
    );

    if (verdict.ok) {
      if (!answer) {
        // 模型明确说不知道
        return { ok: true, answer: '', attempts, usage: call.usage, model: call.model, reason: '模型无法确定（空格）' };
      }
      return {
        ok: true,
        answer,
        filled: verdict.filled,
        attempts,
        usage: call.usage,
        model: call.model,
        reason: call.reason,
      };
    }

    if (!requireVerified) {
      // 不要求自检，直接返回模型原文
      return { ok: true, answer, attempts, usage: call.usage, model: call.model, reason: call.reason, unverified: true };
    }

    // 构造重问指令
    extraInstruction = buildRetryInstruction(env, answer, verdict);
    if (attempt < maxAttempts) await sleep(400);
  }

  // 所有尝试都没通过自检
  return {
    ok: false,
    answer: '',
    attempts,
    usage: last ? last.usage : null,
    model: last ? last.model : null,
    error: '答案未通过 OCS 匹配自检，已放弃回填（避免填错）',
  };
}

function buildRetryInstruction(env, answer, verdict) {
  const type = String(env.type || '').toLowerCase();
  const options = String(env.options || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const lines = [
    `你上一次给出的 answer 是：${JSON.stringify(answer)}`,
    `但它与题目选项对不上：${verdict.reason}`,
  ];
  if (options.length > 0) {
    lines.push('可选选项只有下面这些，你的答案必须与其中之一【逐字一致】：');
    options.forEach((o, i) => lines.push(`  ${i + 1}. ${JSON.stringify(o)}`));
  }
  if (type === 'multiple') {
    lines.push('多选题请挑出所有正确选项，把它们的原文用 # 连接。');
  } else if (type === 'single') {
    lines.push('单选题请直接复制正确选项的原文，不要写字母序号。');
  } else if (type === 'judgement') {
    lines.push('判断题请直接复制正确选项的原文。');
  } else if (type === 'completion') {
    lines.push('填空题请按空位顺序填写，多个空用 # 连接，空的数量必须与题目一致。');
  }
  lines.push('若确实无法确定，请把 answer 设为空字符串。');
  return lines.join('\n');
}

function truncate(s, n) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ');
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = {
  answerQuestion,
  callDeepSeek,
  buildSystemPrompt,
  buildUserPrompt,
  guessBlankCount,
  inferBlankCount,
  parseModelContent,
  TYPE_CN,
};
