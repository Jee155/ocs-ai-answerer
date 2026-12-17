'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createProvider } = require('./codex-provider');

async function fixture(t, mode = 'success') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-codex-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const filename = path.join(root, 'mock.cjs');
  await fs.writeFile(filename, `
const fs=require('node:fs');const a=process.argv.slice(2);let input='';
if(a.includes('--version')){console.log('codex-cli mock-offline');process.exit(0)}
if(a.includes('login')){console.log('mock login only');process.exit(0)}
process.stdin.setEncoding('utf8');process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{
 const schema=JSON.parse(fs.readFileSync(a[a.indexOf('--output-schema')+1],'utf8'));
 fs.writeFileSync(${JSON.stringify(path.join(root, 'capture.json'))},JSON.stringify({args:a,cwd:process.cwd(),input,home:process.env.CODEX_HOME,key:process.env.CODEX_API_KEY,schema}));
 if(${JSON.stringify(mode)}==='timeout'){setInterval(()=>{},1000);return;}
 if(${JSON.stringify(mode)}==='failure'){console.error('not surfaced');process.exit(9)}
 if(${JSON.stringify(mode)}==='bad'){console.log('not json');return;}
 if(${JSON.stringify(mode)}==='tool'){console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution'}}));return;}
 const answer=${JSON.stringify(mode)}==='schema'?{answer:2,reason:'mock'}:{answer:'测试答案',reason:'离线模拟'};
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(answer)}}));
 console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:2}}));
});`);
  return { root, provider: createProvider({ binary: process.execPath, baseArgs: [filename], env: { ...process.env, LOCALAPPDATA: root, CODEX_API_KEY: 'mock-not-a-credential' } }) };
}

test('exec uses isolated home, stdin, schema, image and cleans temporary input', async t => {
  const { root, provider } = await fixture(t);
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=';
  const result = await provider.callCodex({ api: { provider: 'codex', model: 'mock-model' } }, { title: '离线夹具', images: [image] }, 'mock retry');
  assert.equal(result.answer, '测试答案');
  assert.equal(result.model, 'mock-model');
  assert.equal(result.parseMode, 'json');
  assert.deepEqual(result.usage, { input_tokens: 1, output_tokens: 2 });
  const captured = JSON.parse(await fs.readFile(path.join(root, 'capture.json'), 'utf8'));
  assert.equal(captured.home, path.join(root, 'OCSAI', 'Codex'));
  assert.equal(captured.key, undefined);
  assert.equal(captured.schema.additionalProperties, false);
  assert.ok(captured.input.includes('离线夹具'));
  assert.ok(captured.input.includes('mock retry'));
  assert.ok(!captured.args.includes('离线夹具'));
  assert.ok(captured.args.includes('read-only'));
  for (const flag of ['--ignore-user-config', 'features.shell_tool=false', 'features.view_image=false', 'features.hooks=false', 'features.apps=false', 'features.multi_agent=false', 'web_search="disabled"', 'mcp_servers={}', 'forced_login_method="chatgpt"']) assert.ok(captured.args.includes(flag), flag);
  assert.ok(captured.args.includes('--ephemeral'));
  assert.ok(captured.args.includes('--image'));
  await assert.rejects(fs.stat(captured.cwd), { code: 'ENOENT' });
});

test('status invokes mock version and login status without reading cache', async t => {
  const { provider } = await fixture(t);
  assert.deepEqual(await provider.status(), { installed: true, loggedIn: true, version: 'codex-cli mock-offline' });
  const suggestions = await provider.models();
  assert.equal(suggestions.verified, false);
  assert.equal(suggestions.source, 'official-docs-suggestions');
});

test('invalid image is rejected before execution', async t => {
  const { provider } = await fixture(t);
  for (const image of ['https://example.test/image.png', 'data:image/png;base64,AAAA', 'data:image/png;base64,AB==']) {
    await assert.rejects(provider.callCodex({}, { images: [image] }), /图片/);
  }
});

for (const [mode, pattern] of [['failure', /退出码 9/], ['bad', /JSONL/], ['tool', /工具事件/], ['schema', /Schema/], ['timeout', /超时/]]) {
  test(`${mode} fails closed and removes temporary directory`, async t => {
    const { root, provider } = await fixture(t, mode);
    await assert.rejects(provider.callCodex({ api: { timeoutMs: mode === 'timeout' ? 150 : 5000 } }, { title: 'mock' }), pattern);
    const captured = JSON.parse(await fs.readFile(path.join(root, 'capture.json'), 'utf8'));
    await assert.rejects(fs.stat(captured.cwd), { code: 'ENOENT' });
  });
}

test('unavailable executable has explicit status', async () => {
  const provider = createProvider({ binary: path.join(os.tmpdir(), 'missing-ocs-codex.exe') });
  assert.deepEqual(await provider.status(), { installed: false, loggedIn: false, version: null });
});
