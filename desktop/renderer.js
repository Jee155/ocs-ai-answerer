'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const ui = {
    form: $('config-form'), port: $('server-port'), baseUrl: $('base-url'),
    model: $('api-model'), key: $('api-key'), thinking: $('thinking'),
    codexModel: $('codex-model'), effort: $('reasoning-effort'), cache: $('cache-enabled')
  };
  let state = null;
  let provider = 'deepseek';
  let dirty = false;
  let revision = 0;
  let statePending = false;
  let stopped = false;
  let cacheEntries = [];
  let previousLogs = '';
  let serviceBusy = false;
  let noticeOwner = '';
  const busyButtons = new Set();
  const providerButtons = [...document.querySelectorAll('[data-provider]')];

  function text(value, fallback = '—') {
    return value === undefined || value === null || value === '' ? fallback : String(value);
  }
  function errorText(error) {
    if (typeof error === 'string') return error;
    return error && error.message ? String(error.message) : '操作失败，请检查后端服务后重试。';
  }
  function showNotice(message, kind = '', owner = 'action') {
    const element = $('notice');
    element.textContent = message;
    element.className = `notice ${kind}`;
    element.hidden = false;
    noticeOwner = owner;
  }
  function clearNotice(owner) {
    if (noticeOwner === owner) {
      $('notice').hidden = true;
      noticeOwner = '';
    }
  }
  async function invoke(action, payload) {
    if (!window.desktop || typeof window.desktop.invoke !== 'function') {
      throw new Error('桌面通信桥未就绪：请通过 Electron 应用打开此页面，并确认 preload 暴露 window.desktop.invoke。');
    }
    const result = await window.desktop.invoke(action, payload);
    if (result && result.error) throw new Error(errorText(result.error));
    return result;
  }
  function updateServiceButtons() {
    const ready = !!state;
    $('start-service').disabled = !ready || !!state.running || serviceBusy;
    // An externally started service is visible but is not owned by this desktop session.
    $('stop-service').disabled = !ready || !state.running || !state.owned || serviceBusy;
  }
  async function action(button, label, work) {
    if (busyButtons.has(button)) return;
    const oldLabel = button.textContent;
    const wasDisabled = button.disabled;
    busyButtons.add(button);
    button.disabled = true;
    button.classList.add('loading');
    button.textContent = label;
    button.setAttribute('aria-busy', 'true');
    try {
      clearNotice('action');
      await work();
    } catch (error) {
      showNotice(`${oldLabel}失败：${errorText(error)}`, 'error');
    } finally {
      busyButtons.delete(button);
      button.textContent = oldLabel;
      button.classList.remove('loading');
      button.removeAttribute('aria-busy');
      button.disabled = wasDisabled;
      updateServiceButtons();
      $('save-config').disabled = !state || busyButtons.has($('save-config'));
    }
  }
  function setProvider(value) {
    provider = value === 'codex' ? 'codex' : 'deepseek';
    providerButtons.forEach((button) => {
      const selected = button.dataset.provider === provider;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    $('deepseek-fields').hidden = provider !== 'deepseek';
    $('codex-fields').hidden = provider !== 'codex';
  }
  function markDirty() {
    dirty = true;
    revision += 1;
    $('dirty-status').textContent = '未保存';
    $('dirty-status').className = 'pill unsaved';
    $('save-hint').textContent = '有未保存的修改；测试、模型列表及启动使用已保存配置。';
  }
  function markClean() {
    dirty = false;
    $('dirty-status').textContent = '已保存';
    $('dirty-status').className = 'pill';
    $('save-hint').textContent = '配置仅在点击保存时写入。';
  }
  function hydrateForm(config) {
    if (!config || dirty || ui.form.contains(document.activeElement)) return;
    ui.port.value = config.server?.port ?? '';
    ui.baseUrl.value = config.api?.baseUrl ?? '';
    ui.model.value = config.api?.model ?? '';
    ui.thinking.checked = !!config.api?.thinking;
    ui.codexModel.value = config.codex?.model ?? '';
    const effort = config.codex?.reasoningEffort ?? '';
    if (![...ui.effort.options].some((option) => option.value === effort)) {
      const option = document.createElement('option');
      option.value = effort;
      option.textContent = effort;
      ui.effort.append(option);
    }
    ui.effort.value = effort;
    ui.cache.checked = !!config.cache?.enabled;
    setProvider(config.api?.provider);
    // Never hydrate the password input, even if a malformed state contains a key.
    $('save-config').disabled = busyButtons.has($('save-config'));
  }
  function renderCodex(codex) {
    if (!codex) return;
    $('codex-account-status').textContent = !codex.installed ? '未安装' : codex.loggedIn ? '已登录' : '未登录';
    $('codex-account-status').className = `pill${codex.installed && codex.loggedIn ? ' success' : ''}`;
    $('codex-version').textContent = codex.installed
      ? `Codex 已安装${codex.version ? ` · ${codex.version}` : ''}`
      : '尚未检测到 Codex，请先完成 Codex 安装。';
  }
  function renderCodexLogin(login) {
    const panel = $('codex-login-panel');
    if (!panel) return;
    if (!login || (!login.running && !login.code && !login.error && !login.ok)) { panel.hidden = true; return; }
    panel.hidden = false;
    const title = $('codex-login-title');
    const hint = $('codex-login-hint');
    const codeEl = $('codex-login-code');
    if (login.running) {
      title.textContent = 'Codex 设备码登录 · 等待验证';
      codeEl.textContent = login.code || '等待中…';
      $('codex-open-login').disabled = !login.url;
      $('codex-copy-url').disabled = !login.url;
      $('codex-copy-code').disabled = !login.code;
      hint.textContent = login.code
        ? '在浏览器中打开下方页面，并输入这个一次性验证码完成登录。'
        : '正在向 OpenAI 请求一次性设备码…';
    } else if (login.ok) {
      title.textContent = 'Codex 登录成功';
      codeEl.textContent = '已登录';
      $('codex-open-login').disabled = true;
      $('codex-copy-url').disabled = true;
      $('codex-copy-code').disabled = true;
      hint.textContent = '设备码验证已完成，现在可以切回模型配置并点击“保存配置”。';
    } else {
      title.textContent = 'Codex 登录未完成';
      codeEl.textContent = '失败';
      $('codex-open-login').disabled = true;
      $('codex-copy-url').disabled = true;
      $('codex-copy-code').disabled = true;
      hint.textContent = login.error || '登录流程已结束，请重新点击“登录 Codex”。';
    }
  }
  function renderHealth(health) {
    if (typeof health === 'boolean') return health ? '健康' : '未就绪';
    if (typeof health === 'string') return health || '未就绪';
    if (health && typeof health === 'object') {
      if (typeof health.ok === 'boolean') return health.ok ? '健康' : text(health.reason || health.message, '检查失败');
      return text(health.status || health.message, '状态未知');
    }
    return '未检查';
  }
  function renderLogs(logs) {
    const lines = Array.isArray(logs) ? logs.map((line) => String(line)) : [];
    const signature = JSON.stringify(lines);
    if (signature === previousLogs) return;
    previousLogs = signature;
    const container = $('logs');
    const fragment = document.createDocumentFragment();
    if (!lines.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = '暂无运行日志';
      fragment.append(empty);
    } else {
      lines.forEach((line) => {
        const entry = document.createElement('p');
        entry.className = 'log-line';
        entry.textContent = line;
        fragment.append(entry);
      });
    }
    container.replaceChildren(fragment);
    $('log-count').textContent = `${lines.length} 条`;
    if ($('follow-logs').checked) container.scrollTop = container.scrollHeight;
  }
  function renderState(next) {
    if (!next || typeof next !== 'object' || !next.config) throw new Error('state 返回格式异常：缺少 config。');
    state = next;
    $('running-status').textContent = next.running ? '运行中' : '已停止';
    $('running-dot').classList.toggle('running', !!next.running);
    $('ownership-status').textContent = next.running ? (next.owned ? '由当前桌面会话管理' : '外部服务 · 当前会话仅查看') : '首次打开不会自动启动服务';
    $('health-status').textContent = renderHealth(next.health);
    $('port-status').textContent = `本地监听端口 ${text(next.config.server?.port)}`;
    const isCodex = next.config.api?.provider === 'codex';
    $('model-status').textContent = text(isCodex ? next.config.codex?.model : next.config.api?.model, '未配置模型');
    $('provider-status').textContent = isCodex ? 'OpenAI Codex · 订阅登录' : 'DeepSeek · API 接入';
    $('service-description').textContent = next.running && !next.owned ? '检测到外部服务，请在其启动位置停止服务。' : '首次需手动启动；保存配置将自动重启本应用管理的运行中服务。';
    $('data-directory').textContent = text(next.dataDir, '数据目录未返回');
    $('key-status').textContent = next.config.api?.hasApiKey ? '已有密钥' : '未设置';
    ui.key.placeholder = next.config.api?.hasApiKey ? '已保存密钥；留空保持不变' : '输入 API Key';
    renderCodex(next.codex);
    renderCodexLogin(next.codexLogin);
    renderLogs(next.logs);
    hydrateForm(next.config);
    updateServiceButtons();
    $('save-config').disabled = busyButtons.has($('save-config'));
    $('sync-status').textContent = `已同步 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
  }
  async function refreshState() {
    if (statePending || stopped) return;
    statePending = true;
    try {
      renderState(await invoke('state'));
      clearNotice('poll');
    } catch (error) {
      $('sync-status').textContent = '同步失败 · 2 秒后重试';
      showNotice(`状态同步失败：${errorText(error)}`, 'error', 'poll');
    } finally {
      statePending = false;
    }
  }
  function configPatch() {
    const port = Number(ui.port.value);
    if (!ui.port.value || !Number.isInteger(port) || port < 1024 || port > 65535) {
      ui.port.focus();
      throw new Error('服务端口应为 1024–65535 的整数。');
    }
    if (provider === 'deepseek') {
      let url;
      try { url = new URL(ui.baseUrl.value.trim()); } catch { ui.baseUrl.focus(); throw new Error('请输入有效的 API 地址。'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('API 地址应使用 HTTP 或 HTTPS，且不包含用户名或密码。');
      if (!ui.model.value.trim()) { ui.model.focus(); throw new Error('请输入模型名称。'); }
    } else if (!ui.codexModel.value.trim()) {
      ui.codexModel.focus();
      throw new Error('请输入 Codex 模型名称。');
    }
    return {
      server: { port },
      api: { provider, baseUrl: ui.baseUrl.value.trim(), model: ui.model.value.trim(), apiKey: ui.key.value, thinking: ui.thinking.checked },
      codex: { model: ui.codexModel.value.trim(), reasoningEffort: ui.effort.value },
      cache: { enabled: ui.cache.checked }
    };
  }
  function requireSuccess(result) {
    if (result && result.ok === false) throw new Error(text(result.reason || result.message, '后端报告操作失败。'));
    return result;
  }
  function dateLabel(value) {
    if (!value) return '保存时间未知';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', { hour12: false });
  }
  function renderCache() {
    const query = $('cache-search').value.trim().toLocaleLowerCase();
    const entries = cacheEntries.filter((entry) => `${entry.title ?? ''}\n${entry.answer ?? ''}`.toLocaleLowerCase().includes(query));
    const fragment = document.createDocumentFragment();
    if (!entries.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = query ? '没有匹配的缓存内容' : '缓存空空如也，答题后可在这里查看记录。';
      fragment.append(empty);
    }
    entries.forEach((entry) => {
      const details = document.createElement('details');
      details.className = 'cache-entry';
      const summary = document.createElement('summary');
      summary.textContent = text(entry.title, '未命名题目');
      const time = document.createElement('time');
      time.textContent = dateLabel(entry.savedAt);
      const answer = document.createElement('div');
      answer.className = 'cache-answer';
      answer.textContent = text(entry.answer, '暂无答案');
      details.append(summary, time, answer);
      fragment.append(details);
    });
    $('cache-list').replaceChildren(fragment);
  }
  async function refreshCache() {
    const result = await invoke('cache');
    if (!result || !Array.isArray(result.entries)) throw new Error('cache 返回格式异常：缺少 entries 数组。');
    cacheEntries = result.entries.filter((entry) => entry && typeof entry === 'object');
    $('cache-count').textContent = `${result.count ?? cacheEntries.length} 条`;
    renderCache();
  }

  providerButtons.forEach((button) => button.addEventListener('click', () => {
    if (provider === button.dataset.provider) return;
    setProvider(button.dataset.provider);
    markDirty();
  }));
  ui.form.addEventListener('input', markDirty);
  ui.form.addEventListener('change', (event) => {
    if (event.target instanceof HTMLSelectElement) markDirty();
  });
  ui.form.addEventListener('focusout', () => {
    // The microtask observes the next focused field, so tabbing within the form is preserved.
    queueMicrotask(() => { if (state) hydrateForm(state.config); });
  });
  ui.form.addEventListener('submit', (event) => {
    event.preventDefault();
    action($('save-config'), '正在保存…', async () => {
      const patch = configPatch();
      const savedRevision = revision;
      requireSuccess(await invoke('save', patch));
      if (revision === savedRevision) {
        ui.key.value = '';
        markClean();
      }
      showNotice(revision === savedRevision ? '配置已保存。本应用管理的运行中服务已自动重启，停止中的服务仍需手动启动。' : '提交的配置已保存；保存过程中产生的新修改仍待保存。', 'success');
      await refreshState();
    });
  });
  $('refresh-state').addEventListener('click', () => action($('refresh-state'), '正在刷新…', refreshState));
  ['start', 'stop'].forEach((operation) => {
    const button = $(`${operation}-service`);
    button.addEventListener('click', () => action(button, operation === 'start' ? '正在启动…' : '正在停止…', async () => {
      serviceBusy = true;
      updateServiceButtons();
      try {
        requireSuccess(await invoke(operation));
        showNotice(operation === 'start' ? `服务启动操作已完成。${dirty ? '未保存的表单修改尚未应用。' : ''}` : '服务停止操作已完成。', 'success');
        await refreshState();
      } finally { serviceBusy = false; }
    }));
  });
  $('test-connection').addEventListener('click', () => action($('test-connection'), '正在测试…', async () => {
    $('test-result').hidden = false;
    $('test-title').textContent = '正在测试已保存的连接配置…';
    $('test-message').textContent = dirty ? '表单有未保存的修改，本次测试使用后端已保存配置。' : '等待模型响应…';
    try {
      const result = await invoke('test');
      if (!result || typeof result.ok !== 'boolean') throw new Error('test 返回格式异常：缺少 ok。');
      $('test-title').textContent = result.ok ? '连接测试成功' : '连接测试失败';
      $('test-message').textContent = result.ok ? text(result.answer, '模型已成功响应。') : text(result.reason, '后端未返回失败原因。');
      if (!result.ok) showNotice(`连接测试失败：${text(result.reason, '请检查已保存配置。')}`, 'error');
    } catch (error) {
      $('test-title').textContent = '连接测试失败';
      $('test-message').textContent = errorText(error);
      throw error;
    }
  }));
  ['load-models', 'load-codex-models'].forEach((id) => {
    $(id).addEventListener('click', () => action($(id), '正在获取…', async () => {
      // models has no payload: the backend always uses the saved provider.
      const savedProvider = state?.config?.api?.provider;
      if (savedProvider !== provider) throw new Error('请先保存提供商切换，再获取对应模型列表。');
      const result = await invoke('models');
      if (!result || !Array.isArray(result.models)) throw new Error('models 返回格式异常：缺少 models 数组。');
      const codex = savedProvider === 'codex';
      const fragment = document.createDocumentFragment();
      result.models.forEach((model) => {
        if (!model || !model.id) return;
        const option = document.createElement('option');
        option.value = String(model.id);
        option.label = text(model.name, String(model.id));
        fragment.append(option);
      });
      $(codex ? 'codex-model-list' : 'model-list').replaceChildren(fragment);
      const unverified = codex && (result.verified !== true || result.models.some((model) => model?.verified === false));
      $(codex ? 'codex-models-hint' : 'models-hint').textContent = unverified
        ? `Codex 建议模型 ID（${result.models.length} 个），尚未由当前账户验证；可手动输入模型名称。`
        : `已从后端保存的配置获取 ${result.models.length} 个模型；仍可输入自定义名称。`;
      if (!result.models.length) showNotice('后端返回的模型列表为空，仍可直接输入模型名称。');
      else if (unverified) showNotice('Codex 建议模型 ID，尚未由当前账户验证；可手动输入模型名称。');
      else if (dirty) showNotice('模型列表已更新，本次获取使用后端已保存配置。');
    }));
  });
  $('codex-login').addEventListener('click', () => action($('codex-login'), '正在登录…', async () => {
    const result = requireSuccess(await invoke('codexLogin'));
    // Some backends return a device-flow message; show it only in the notice, not in logs.
    const message = result?.message || result?.instructions;
    showNotice(message ? String(message) : 'Codex 登录操作已提交；请使用设备码登录面板完成验证。');
    await refreshState();
  }));
  $('codex-open-login').addEventListener('click', () => action($('codex-open-login'), '正在打开…', async () => {
    requireSuccess(await invoke('codexOpenLogin'));
  }));
  $('codex-copy-code').addEventListener('click', () => action($('codex-copy-code'), '正在复制…', async () => {
    const code = state?.codexLogin?.code;
    if (!code) throw new Error('还没有获取到验证码，请稍等。');
    requireSuccess(await invoke('copyText', code));
    showNotice('设备码已复制。', 'success');
  }));
  $('codex-copy-url').addEventListener('click', () => action($('codex-copy-url'), '正在复制…', async () => {
    const url = state?.codexLogin?.url;
    if (!url) throw new Error('还没有获取到登录链接，请稍等。');
    requireSuccess(await invoke('copyText', url));
    showNotice('登录链接已复制。', 'success');
  }));
  $('codex-status').addEventListener('click', () => action($('codex-status'), '正在检查…', async () => {
    const result = requireSuccess(await invoke('codexStatus'));
    renderCodex(result?.codex || result);
    await refreshState();
  }));
  $('copy-config').addEventListener('click', () => action($('copy-config'), '正在复制…', async () => {
    requireSuccess(await invoke('copyConfig'));
    showNotice(`OCS 配置已复制到剪贴板。${dirty ? '复制使用已保存配置，未保存的修改尚未应用。' : ''}`, 'success');
  }));
  $('open-data').addEventListener('click', () => action($('open-data'), '正在打开…', async () => {
    requireSuccess(await invoke('openData'));
  }));
  $('refresh-cache').addEventListener('click', () => action($('refresh-cache'), '正在刷新…', refreshCache));
  $('cache-search').addEventListener('input', renderCache);
  $('clear-cache').addEventListener('click', () => $('clear-dialog').showModal());
  $('cancel-clear').addEventListener('click', () => $('clear-dialog').close());
  $('confirm-clear').addEventListener('click', () => action($('confirm-clear'), '正在清空…', async () => {
    requireSuccess(await invoke('clearCache'));
    $('clear-dialog').close();
    // Purge the old view immediately, even if the subsequent refresh fails.
    cacheEntries = [];
    $('cache-count').textContent = '0 条';
    renderCache();
    showNotice('答案缓存已清空。', 'success');
    await refreshCache();
  }));
  document.querySelectorAll('.nav-link').forEach((link) => link.addEventListener('click', () => {
    document.querySelectorAll('.nav-link').forEach((item) => item.classList.toggle('active', item === link));
  }));
  const poll = setInterval(refreshState, 2000);
  window.addEventListener('beforeunload', () => {
    stopped = true;
    clearInterval(poll);
  });
  refreshState();
  action($('refresh-cache'), '正在加载…', refreshCache);
})();
