'use strict';

// Official Codex CLI adapter. Authentication remains owned by Codex, never read here.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const SCHEMA = { type: 'object', properties: { answer: { type: 'string' }, reason: { type: 'string' } }, required: ['answer', 'reason'], additionalProperties: false };
const MAX_OUTPUT = 4 * 1024 * 1024;
const MAX_IMAGE = 10 * 1024 * 1024;

function createProvider(deps = {}) {
  const environment = deps.env || process.env;
  const spawn = deps.spawn || cp.spawn;
  const platform = deps.platform || process.platform;
  const baseArgs = deps.baseArgs || [];
  const children=new Set();
  function cancelAll(){for(const child of children)killTree(child);children.clear();}
  const home = path.join(environment.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'OCSAI', 'Codex');
  function binary() {
    if (deps.binary) return deps.binary;
    if (environment.OCS_CODEX_BINARY) return path.resolve(environment.OCS_CODEX_BINARY);
    const candidates = [
      (deps.resourcesPath || process.resourcesPath) && path.join(deps.resourcesPath || process.resourcesPath, 'codex', 'bin', 'codex.exe'),
      (deps.resourcesPath || process.resourcesPath) && path.join(deps.resourcesPath || process.resourcesPath, 'codex', 'codex.exe'),
      path.join(__dirname, 'runtime', 'codex', 'bin', 'codex.exe'),
      path.join(__dirname, 'runtime', 'codex', 'codex.exe'),
      ...String(environment.PATH || environment.Path || '').split(path.delimiter).filter(Boolean).map(p => path.join(p.replace(/^"|"$/g, ''), platform === 'win32' ? 'codex.exe' : 'codex')),
    ].filter(Boolean);
    return candidates.find(p => fs.existsSync(p)) || null;
  }
  function childEnv() {
    const result = { ...environment, CODEX_HOME: home };
    // Do not inherit API-key overrides or alternate service credentials.
    for (const key of ['CODEX_API_KEY', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_BASE_URL', 'CODEX_MANAGED_PACKAGE_ROOT']) delete result[key];
    return result;
  }
  function killTree(child) {
    if (!child || !child.pid) return;
    if (platform === 'win32') {
      const utility = path.join(environment.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
      try {
        const killer = spawn(utility, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore' });
        killer.on('error', () => { try { child.kill('SIGKILL'); } catch {} });
      } catch { try { child.kill('SIGKILL'); } catch {} }
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
    }
  }
  function run(args, options = {}) {
    const executable = binary();
    if (!executable) return Promise.reject(new Error('未找到 Codex CLI，请配置 OCS_CODEX_BINARY 或随程序附带官方 CLI'));
    return new Promise((resolve, reject) => {
      let child, settled = false, output = '', stderr = '', size = 0, timer;
      const decoder = new StringDecoder('utf8');
      function finish(error, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        error ? reject(error) : resolve(value);
      }
      try {
        child = spawn(executable, [...baseArgs, '-c', 'cli_auth_credentials_store="file"', ...args], {
          cwd: options.cwd || os.tmpdir(), env: childEnv(), shell: false, windowsHide: true,
          detached: platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (e) { finish(new Error(`Codex 启动失败: ${e.code || 'spawn'}`)); return; }
      children.add(child);child.on('close',()=>children.delete(child));
      timer = setTimeout(() => { killTree(child); finish(new Error('Codex 请求超时')); }, Math.min(options.timeoutMs || 50000, options.loginFlow ? 600000 : 50000));
      child.on('error', e => finish(new Error(`Codex 启动失败: ${e.code || 'spawn'}`)));
      child.stdout.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_OUTPUT) { killTree(child); finish(new Error('Codex 输出超过限制')); return; }
        const text = decoder.write(chunk); output += text;
        if (options.onLog) options.onLog(text);
      });
      child.stderr.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_OUTPUT) { killTree(child); finish(new Error('Codex 输出超过限制')); return; }
        stderr += chunk.toString('utf8');
        if (options.onLog) options.onLog(chunk.toString('utf8'));
      });
      child.stdin.on('error', () => {});
      child.on('close', code => { output += decoder.end(); finish(null, { code, stdout: output, stderr }); });
      child.stdin.end(options.input || '');
    });
  }
  async function status() {
    if (!binary()) return { installed: false, loggedIn: false, version: null };
    try {
      await fsp.mkdir(home, { recursive: true });
      const version = await run(['--version'], { timeoutMs: 5000 });
      if (version.code !== 0) return { installed: false, loggedIn: false, version: null };
      const login = await run(['login', 'status'], { timeoutMs: 5000 });
      return { installed: true, loggedIn: login.code === 0, version: version.stdout.trim().slice(0, 120) };
    } catch { return { installed: false, loggedIn: false, version: null }; }
  }
  async function login(onLog, onAuth) {
    await fsp.mkdir(home, { recursive: true });
    // Device code is displayed to the human; no auth-cache inspection.
    // CLI output contains ANSI colors; parse URL + one-time code for the GUI.
    let buffer = '';
    let pendingAuth = onAuth;
    const feed = (chunk) => {
      if (!pendingAuth) return;
      buffer += String(chunk).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
      if (buffer.length > 20000) buffer = buffer.slice(-10000);
      const urlMatch = buffer.match(/https?:\/\/[^\s<>"']+/);
      const codeMatch = buffer.match(/\b[A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8})+\b/);
      if (!urlMatch || !codeMatch) return;
      const auth = { url: urlMatch[0].replace(/[)\],.;]+$/, ''), code: codeMatch[0] };
      pendingAuth = null; // call exactly once
      try { onAuth(auth); } catch {}
    };
    const wrappedLog = (text) => {
      feed(text);
      if (onLog) onLog(text);
    };
    const result = await run(['login', '--device-auth'], { onLog: wrappedLog, timeoutMs: 600000, loginFlow: true });
    if (result.code !== 0) throw new Error(`Codex 登录未完成（退出码 ${result.code}），请重试`);
    return { loggedIn: true };
  }
  async function models() {
    // Suggestions are deliberately not represented as verified account entitlements.
    return { models: [{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol（需账户支持）' }, { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra（需账户支持）' }, { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol（需账户支持）' }], source: 'official-docs-suggestions', verified: false };
  }
  async function callCodex(config = {}, question = {}, extra = '') {
    const startedAt = Date.now();
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ocs-codex-'));
    try {
      const schemaPath = path.join(dir, 'answer.schema.json');
      await fsp.writeFile(schemaPath, JSON.stringify(SCHEMA), { mode: 0o600 });
      const args = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--sandbox', 'read-only', '--color', 'never', '--output-schema', schemaPath];
      // Documented tool switches; read-only alone does not disable commands.
      for (const setting of ['features.shell_tool=false', 'features.view_image=false', 'features.hooks=false', 'features.apps=false', 'features.multi_agent=false', 'web_search="disabled"', 'mcp_servers={}', 'plugins._default.enabled=false', 'forced_login_method="chatgpt"', 'approval_policy="never"']) args.push('-c', setting);
      const api = config.api || {};
      const model = String(config.codex?.model || api.codexModel || (api.provider === 'codex' ? api.model || '' : '')).trim();
      if (model) args.push('--model', model);
      const effort=config.codex?.reasoningEffort || 'low';
      if(['low','medium','high','xhigh'].includes(effort))args.push('-c',`model_reasoning_effort="${effort}"`);
      const images = Array.isArray(question.images) ? question.images.filter(Boolean) : [];
      if (images.length > 8) throw new Error('Codex 每题最多接收 8 张图片');
      let total = 0;
      for (let index = 0; index < images.length; index++) {
        const value = images[index];
        const match = typeof value === 'string' && /^data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value);
        if (!match || match[2].length % 4 !== 0 || match[2].length > Math.ceil(MAX_IMAGE / 3) * 4) throw new Error('Codex 图片必须为有效且小于 10MB 的 base64 data URL');
        const bytes = Buffer.from(match[2], 'base64');
        if (bytes.toString('base64') !== match[2]) throw new Error('Codex 图片 base64 编码非法');
        const ext = match[1].toLowerCase().replace('jpeg', 'jpg');
        const valid = ext === 'png' ? bytes.length >= 45 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.readUInt32BE(8) === 13 && bytes.subarray(12, 16).toString('ascii') === 'IHDR' && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(16) <= 20000 && bytes.readUInt32BE(20) > 0 && bytes.readUInt32BE(20) <= 20000 && bytes.subarray(-8, -4).toString('ascii') === 'IEND'
          : ext === 'jpg' ? bytes.length > 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217
          : ext === 'gif' ? bytes.length >= 14 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii')) && bytes[bytes.length - 1] === 59
          : bytes.length >= 20 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.readUInt32LE(4) + 8 === bytes.length && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
        total += bytes.length;
        if (!valid || bytes.length > MAX_IMAGE || total > 20 * 1024 * 1024) throw new Error('Codex 图片格式或总大小非法');
        const filename = path.join(dir, `image-${index}.${ext}`);
        await fsp.writeFile(filename, bytes, { mode: 0o600 });
        args.push('--image', filename);
      }
      const prompts = require('./answerer'); // Lazy to avoid the answerer/provider cycle.
      const prompt = `${prompts.buildSystemPrompt()}\n\n仅根据题目回答；不要调用工具、运行命令或读取其他文件。\n\n${prompts.buildUserPrompt(question)}${extra ? `\n\n上次校验反馈：${extra}` : ''}`;
      args.push('-');
      const elapsed = Date.now() - startedAt;
      if (elapsed >= 50000) throw new Error('Codex 请求超时');
      const result = await run(args, { cwd: dir, input: prompt, timeoutMs: Math.min(Number(api.timeoutMs) || 50000, 50000 - elapsed) });
      if (result.code !== 0) throw new Error(`Codex 调用失败（退出码 ${result.code}），请检查登录、模型和订阅额度`);
      let rawContent = '', usage = null, completed = false;
      for (const line of result.stdout.split(/\r?\n/).filter(s => s.trim())) {
        let event;
        try { event = JSON.parse(line); } catch { throw new Error('Codex JSONL 响应格式非法'); }
        if (event.type === 'error' || event.type === 'turn.failed') throw new Error('Codex 服务返回失败，请检查账户额度和模型可用性');
        if (event.item && ['command_execution', 'file_change', 'mcp_tool_call', 'web_search'].includes(event.item.type)) throw new Error('Codex 返回了非答题工具事件，本次结果已丢弃');
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') rawContent = event.item.text;
        if (event.type === 'turn.completed') { completed = true; usage = event.usage || null; }
      }
      if (!completed || !rawContent) throw new Error('Codex 未返回完整答案');
      let parsed;
      try { parsed = JSON.parse(rawContent); } catch { throw new Error('Codex 最终答案不是合法 JSON'); }
      if (!parsed || typeof parsed.answer !== 'string' || typeof parsed.reason !== 'string' || Object.keys(parsed).some(k => !['answer', 'reason'].includes(k))) throw new Error('Codex 最终答案未满足 Schema');
      return { answer: parsed.answer, reason: parsed.reason, parseMode: 'json', rawContent, reasoningContent: '', usage, model: model || 'codex-default', elapsedMs: Date.now() - startedAt };
    } finally { await fsp.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); }
  }
  return { callCodex, status, login, models, cancelAll };
}
module.exports = { ...createProvider(), createProvider };
