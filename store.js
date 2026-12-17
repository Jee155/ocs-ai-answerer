'use strict';
/**
 * store.js —— 配置加载 / 答案缓存 / 日志记录（零依赖）
 * =====================================================================
 * 设计原则：
 *   - config.json 里有 API Key，因此该文件必须在 .gitignore 中，永不提交
 *   - 缓存以「题干+选项+题型+图片数量」的 sha1 为键，命中则直接返回，省 token
 *   - 日志分两路：questions.log（每题问答明细）、error.log（异常）
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 桌面版由主进程指定独立数据目录，源码版保持原有目录。
const ROOT = process.env.OCS_DATA_DIR || __dirname;

const DEFAULT_CONFIG = {
  server: {
    host: '127.0.0.1',
    port: 8788,
  },
  api: {
    baseUrl: 'https://api.deepseek.com',
    apiKey: '',
    model: 'deepseek-flash',
    thinking: false,
    jsonOutput: true,
    maxTokens: 1024,
    timeoutMs: 50000,
    imageDetail: 'original',
  },
  answer: {
    maxAttempts: 2,
    requireVerified: true,
  },
  /** 离线模式：仅供自动化测试使用，收到题目直接返回固定答案，不联网、不消耗额度 */
  offline: false,
  cache: {
    enabled: true,
    file: 'data/cache.json',
    ttlHours: 72,
  },
  logging: {
    enabled: true,
    dir: 'data/logs',
    logQuestions: true,
    /** 是否把经过重问才答对的题（低置信度）单独记到 low-confidence.log，方便人工复核 */
    logLowConfidence: true,
    saveImages: false,
  },
};

function deepMerge(base, override) {
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
  if (!override || typeof override !== 'object') return out;
  for (const k of Object.keys(override)) {
    const bv = base ? base[k] : undefined;
    const ov = override[k];
    if (bv && ov && typeof bv === 'object' && typeof ov === 'object' && !Array.isArray(bv) && !Array.isArray(ov)) {
      out[k] = deepMerge(bv, ov);
    } else {
      out[k] = ov;
    }
  }
  return out;
}

function loadConfig(configPath) {
  const p = configPath || path.join(ROOT, 'config.json');
  let raw = {};
  let exists = false;
  if (fs.existsSync(p)) {
    exists = true;
    const text = fs.readFileSync(p, 'utf8');
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error(`config.json 不是合法 JSON（常见原因：多了逗号、用了中文引号、"//" 注释）：${e.message}`);
    }
  }
  const config = deepMerge(DEFAULT_CONFIG, raw);
  config.__configPath = p;
  config.__configExists = exists;
  return config;
}

/** 判断 API Key 是否还是占位符 */
function isPlaceholderKey(key) {
  const k = String(key || '').trim();
  if (!k) return true;
  // 模板/说明性文字（可能出现在字符串任意位置，例如「在这里填入你的 DeepSeek API Key」）
  if (/填入|你的|你的真实|替换|此处|这里|示例|填上|placeholder|your[_\s-]?key|PUT_|REPLACE|CHANGE[_\s-]?ME/i.test(k)) {
    return true;
  }
  // 连续相同字符占位，例如 sk-xxxxxxxx / sk-aaaaaaa
  if (/^(sk-)?(x{4,}|X{4,}|a{6,}|A{6,}|\*{4,}|-{4,})$/i.test(k)) return true;
  if (/^sk-xxxxxxxx/i.test(k)) return true;
  // 过短（真实 DeepSeek Key 形如 sk- + 32 位以上）
  if (k.length < 24) return true;
  return false;
}

/* ------------------------------ 缓存 ------------------------------ */

class AnswerCache {
  constructor(config) {
    this.config = config;
    const c = config.cache || {};
    this.enabled = c.enabled !== false;
    this.ttlMs = Math.max(1, Number(c.ttlHours || 72)) * 3600 * 1000;
    this.file = path.isAbsolute(c.file || '') ? c.file : path.join(ROOT, c.file || 'data/cache.json');
    this.map = new Map();
    this.dirty = false;
    if (this.enabled) this.load();
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const obj = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const now = Date.now();
      let expired = 0;
      for (const [k, v] of Object.entries(obj.entries || {})) {
        if (v && v.savedAt && now - v.savedAt < this.ttlMs) {
          this.map.set(k, v);
        } else {
          expired++;
        }
      }
      if (expired > 0) this.dirty = true;
    } catch (e) {
      // 缓存文件损坏不应影响服务运行
      this.map = new Map();
    }
  }

  static keyOf(env) {
    const h = crypto.createHash('sha1');
    h.update(String(env.type || ''));
    h.update('\u0001');
    h.update(String(env.title || '').replace(/\s+/g, ' ').trim());
    h.update('\u0001');
    h.update(String(env.options || '').replace(/\s+/g, ' ').trim());
    h.update('\u0001');
    h.update(String((Array.isArray(env.images) ? env.images.length : 0)));
    if (Array.isArray(env.images) && env.images.length > 0) {
      // 图片内容参与哈希，避免同题干不同图的题命中错误缓存
      for (const img of env.images) h.update(crypto.createHash('sha1').update(String(img)).digest('hex'));
    }
    return h.digest('hex');
  }

  get(key) {
    if (!this.enabled) return null;
    const v = this.map.get(key);
    if (!v) return null;
    if (Date.now() - (v.savedAt || 0) > this.ttlMs) {
      this.map.delete(key);
      this.dirty = true;
      return null;
    }
    return v;
  }

  set(key, value) {
    if (!this.enabled) return;
    this.map.set(key, Object.assign({ savedAt: Date.now() }, value));
    this.dirty = true;
  }

  save(force) {
    if (!this.enabled || (!this.dirty && !force)) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const entries = {};
      for (const [k, v] of this.map.entries()) entries[k] = v;
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: Date.now(), entries }, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
      this.dirty = false;
    } catch (e) {
      // 缓存写入失败不影响主流程
    }
  }

  stats() {
    return { enabled: this.enabled, size: this.map.size, file: this.file, ttlHours: this.ttlMs / 3600000 };
  }

  clear() {
    this.map.clear();
    this.dirty = true;
    this.save(true);
  }
}

/* ------------------------------ 日志 ------------------------------ */

class Logger {
  constructor(config) {
    this.config = config;
    const lg = config.logging || {};
    this.enabled = lg.enabled !== false;
    const dir = lg.dir || 'data/logs';
    this.dir = path.isAbsolute(dir) ? dir : path.join(ROOT, dir);
    this.logQuestions = lg.logQuestions !== false;
    this.logLowConfidence = lg.logLowConfidence !== false;
    this.enableImageSave = lg.saveImages === true; // 注意：不要与 saveImages() 方法同名
    this.imageDir = path.join(this.dir, 'images');
    this.questionLog = path.join(this.dir, 'questions.log');
    this.errorLog = path.join(this.dir, 'error.log');
    this.lowConfidenceLog = path.join(this.dir, 'low-confidence.log');
    this._queue = [];
    this._timer = null;
    if (this.enabled) {
      try {
        fs.mkdirSync(this.dir, { recursive: true });
      } catch { /* 忽略 */ }
    }
  }

  _write(file, line) {
    this._queue.push({ file, line });
    if (this._timer) return;
    // 批量聚合写入，避免每题都做一次磁盘 IO
    this._timer = setTimeout(() => {
      this._timer = null;
      const batch = this._queue.splice(0);
      const byFile = new Map();
      for (const it of batch) {
        if (!byFile.has(it.file)) byFile.set(it.file, []);
        byFile.get(it.file).push(it.line);
      }
      for (const [file, lines] of byFile.entries()) {
        try {
          fs.appendFileSync(file, lines.join('\n') + '\n', 'utf8');
        } catch { /* 忽略 */ }
      }
    }, 300);
    if (this._timer.unref) this._timer.unref();
  }

  question(record) {
    if (!this.enabled || !this.logQuestions) return;
    this._write(this.questionLog, JSON.stringify(Object.assign({ ts: new Date().toISOString() }, record)));
  }

  /** 记录低置信度的题（经过重问才通过、或被放弃的题），便于人工复核 */
  lowConfidence(record) {
    if (!this.enabled || !this.logLowConfidence) return;
    this._write(this.lowConfidenceLog, JSON.stringify(Object.assign({ ts: new Date().toISOString() }, record)));
  }

  error(scope, message, extra) {
    if (!this.enabled) return;
    const line = JSON.stringify(Object.assign(
      { ts: new Date().toISOString(), scope, message: String(message) },
      extra || {}
    ));
    this._write(this.errorLog, line);
  }

  /** 可选：把题目图片落盘，便于事后人工核对 */
  saveImages(env, cacheKey) {
    if (!this.enabled || !this.enableImageSave) return [];
    const images = Array.isArray(env.images) ? env.images : [];
    if (images.length === 0) return [];
    try {
      fs.mkdirSync(this.imageDir, { recursive: true });
    } catch {
      return [];
    }
    const saved = [];
    images.forEach((img, i) => {
      const m = /^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/i.exec(String(img));
      if (!m) return;
      const ext = m[1].toLowerCase().replace('jpeg', 'jpg');
      const name = `${new Date().toISOString().slice(0, 10)}_${cacheKey.slice(0, 10)}_${i + 1}.${ext}`;
      try {
        fs.writeFileSync(path.join(this.imageDir, name), Buffer.from(m[2], 'base64'));
        saved.push(name);
      } catch { /* 忽略 */ }
    });
    return saved;
  }

  flush() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    const batch = this._queue.splice(0);
    const byFile = new Map();
    for (const it of batch) {
      if (!byFile.has(it.file)) byFile.set(it.file, []);
      byFile.get(it.file).push(it.line);
    }
    for (const [file, lines] of byFile.entries()) {
      try {
        fs.appendFileSync(file, lines.join('\n') + '\n', 'utf8');
      } catch { /* 忽略 */ }
    }
  }
}

module.exports = {
  ROOT,
  DEFAULT_CONFIG,
  loadConfig,
  isPlaceholderKey,
  AnswerCache,
  Logger,
  deepMerge,
};
