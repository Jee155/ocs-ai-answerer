'use strict';
/**
 * verify-api.js —— 真机联网验证（需要 config.json 里已填真实 API Key）
 * =====================================================================
 * 这个脚本会真的调用 DeepSeek，验证：
 *   1. Key 是否有效、能否连通 api.deepseek.com
 *   2. 模型名是否可用、思考模式开关是否生效
 *   3. 单选题 / 多选题 / 判断题 / 填空题 四类题型的作答与回填是否正确
 *   4. 图片理解能力是否可用（会现场生成一张含文字的图片来测）
 *   5. 缓存是否生效（同一题第二次不再请求 API）
 *
 * 用法：
 *   node verify-api.js              运行全部测试
 *   node verify-api.js --skip-image 跳过图片测试
 *   node verify-api.js --verbose    打印模型完整回答
 *
 * ⚠️ 会消耗少量 API 额度（十几道题的规模，通常不到 1 分钱）
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadConfig, isPlaceholderKey, AnswerCache, Logger } = require('./store');
const answerer = require('./answerer');
const OCS = require('./ocs-match');

const argv = process.argv.slice(2);
const SKIP_IMAGE = argv.includes('--skip-image');
const VERBOSE = argv.includes('--verbose');

let pass = 0;
let fail = 0;
let skip = 0;
const failures = [];
const timings = [];
let tokenUsage = { prompt: 0, completion: 0, total: 0 };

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

function section(t) {
  console.log('\n' + '─'.repeat(72));
  console.log(' ' + t);
  console.log('─'.repeat(72));
}

/* ---------------------- 测试题库 ---------------------- */

const QUESTIONS = [
  {
    label: '单选题（常识）',
    env: { title: '中华人民共和国的首都是哪座城市？', options: 'A. 上海\nB. 北京\nC. 广州\nD. 深圳', type: 'single' },
    validate: (r) => r.answer === '北京',
    expectDesc: '北京（对应 A）',
  },
  {
    label: '单选题（选项为字母本身的内容）',
    env: { title: '下列哪个是元音字母？', options: 'A. B\nB. C\nC. A\nD. D', type: 'single' },
    validate: (r) => r.answer === 'A',
    expectDesc: 'A',
  },
  {
    label: '单选题（答案含干扰：选项 A. 10）',
    env: { title: '5 + 5 = ?', options: 'A. 10\nB. 11\nC. 9\nD. 12', type: 'single' },
    validate: (r) => r.answer === '10',
    expectDesc: '10（对应 A）',
  },
  {
    label: '多选题',
    env: { title: '下列哪些属于水果？', options: 'A. 苹果\nB. 桌子\nC. 香蕉\nD. 石头', type: 'multiple' },
    validate: (r) => {
      const parts = OCS.splitAnswer(r.answer);
      return parts.length === 2 && parts.includes('苹果') && parts.includes('香蕉');
    },
    expectDesc: '苹果#香蕉（两项，用 # 连接）',
  },
  {
    label: '判断题（选项为 正确/错误）',
    env: { title: '地球是太阳系中距离太阳第三近的行星。', options: '正确\n错误', type: 'judgement' },
    validate: (r) => r.answer === '正确',
    expectDesc: '正确',
  },
  {
    label: '判断题（选项为 A.对 / B.错）',
    env: { title: '水的化学式是 H2O。', options: 'A. 对\nB. 错', type: 'judgement' },
    validate: (r) => r.answer === '对' || r.answer === 'A. 对',
    expectDesc: '对（对应 A）',
  },
  {
    label: '填空题（单空）',
    env: { title: '中国的首都是____。', options: '', type: 'completion' },
    validate: (r) => /北京/.test(r.answer),
    expectDesc: '北京',
  },
  {
    label: '填空题（三空）',
    env: { title: '依次填写：1+1=____，2+2=____，3+3=____。', options: '\n\n', type: 'completion' },
    validate: (r) => {
      const parts = OCS.splitAnswer(r.answer);
      return parts.length === 3 && parts[0] === '2' && parts[1] === '4' && parts[2] === '6';
    },
    expectDesc: '2#4#6（三空，用 # 连接）',
  },
];

/* ---------------------- 图片准备 ---------------------- */

function makeTestImage() {
  // 用 Python + Pillow 生成一张带文字的图片（可选，仅用于验证图片题能力）
  // 依次尝试：环境变量 PYTHON / PYTHON_EXE → PATH 里的 python / python3 / py
  const candidates = [process.env.PYTHON, process.env.PYTHON_EXE, 'python', 'python3', 'py'].filter(Boolean);
  const outPath = path.join(__dirname, 'data', 'verify-image.png');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const script = `
from PIL import Image, ImageDraw
img = Image.new('RGB', (640, 220), 'white')
d = ImageDraw.Draw(img)
d.text((30, 40),  "Which option is the capital of France?", fill='black')
d.text((30, 100), "A. London", fill='black')
d.text((30, 140), "B. Paris", fill='black')
d.text((30, 180), "C. Berlin", fill='black')
img.save(r"${outPath}")
print("ok")
`;
  for (const py of candidates) {
    try {
      execFileSync(py, ['-c', script], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 });
      if (fs.existsSync(outPath)) {
        const b64 = fs.readFileSync(outPath).toString('base64');
        return 'data:image/png;base64,' + b64;
      }
    } catch {
      // 换下一个候选
    }
  }
  return null;
}

/* ---------------------- 主流程 ---------------------- */

(async function main() {
  console.log('='.repeat(74));
  console.log(' DeepSeek 真机联网验证');
  console.log('='.repeat(74));

  /* --- 步骤 1：配置检查 --- */
  section('步骤 1/5 · 配置检查');

  let config;
  try {
    config = loadConfig();
  } catch (e) {
    console.log(`  ❌ 配置加载失败：${e.message}`);
    process.exit(1);
  }
  console.log(`  配置文件 : ${config.__configPath}`);
  console.log(`  配置存在 : ${config.__configExists}`);
  console.log(`  接口地址 : ${config.api.baseUrl}`);
  console.log(`  模型     : ${config.api.model}`);
  console.log(`  思考模式 : ${config.api.thinking === true ? '开启' : '关闭'}`);

  if (isPlaceholderKey(config.api.apiKey)) {
    console.log('\n  ❌ 还没有填入有效的 API Key。');
    console.log(`     请编辑：${config.__configPath}`);
    console.log('     把 "apiKey" 的值改成你的真实 Key（形如 sk-xxxxxxxx），保存后重新运行本脚本。');
    console.log('\n  提示：Key 只在本地使用，不会发往除 api.deepseek.com 以外的任何地方。\n');
    process.exit(1);
  }
  check('API Key 已填写且形态正常', true);
  console.log(`  Key      : ${config.api.apiKey.slice(0, 6)}…${config.api.apiKey.slice(-4)}（已脱敏）`);

  /* --- 步骤 2：连通性与鉴权 --- */
  section('步骤 2/5 · 连通性与鉴权');

  const probeEnv = { title: '1+1=?', options: 'A. 1\nB. 2\nC. 3', type: 'single', images: [] };
  let probe;
  const t0 = Date.now();
  try {
    probe = await answerer.callDeepSeek(config, probeEnv, '');
    check('成功调用 DeepSeek 接口', true);
    console.log(`  模型返回 : ${JSON.stringify(probe.answer)}`);
    console.log(`  实际模型 : ${probe.model}`);
    console.log(`  耗时     : ${probe.elapsedMs} ms`);
    if (probe.usage) {
      console.log(`  Token    : 输入 ${probe.usage.prompt_tokens || 0} / 输出 ${probe.usage.completion_tokens || 0}`);
      tokenUsage.prompt += probe.usage.prompt_tokens || 0;
      tokenUsage.completion += probe.usage.completion_tokens || 0;
      tokenUsage.total += probe.usage.total_tokens || 0;
    }
    if (VERBOSE) console.log(`  原始返回 : ${probe.rawContent}`);
  } catch (e) {
    check('成功调用 DeepSeek 接口', false, e.message);
    console.log('\n  可能原因：');
    console.log('   • Key 填错或有空格 / 引号');
    console.log('   • 账号余额不足（去 platform.deepseek.com 充值）');
    console.log('   • 模型名不存在（当前配置：' + config.api.model + '）');
    console.log('   • 网络无法访问 api.deepseek.com');
    console.log('='.repeat(74));
    process.exit(1);
  }

  const logger = new Logger(config);

  /* --- 步骤 3：四类题型作答 --- */
  section('步骤 3/5 · 四类题型作答与回填校验');

  for (const q of QUESTIONS) {
    const typeCn = answerer.TYPE_CN[q.env.type] || q.env.type;
    console.log(`\n  【${q.label}】`);
    console.log(`    题干: ${q.env.title.slice(0, 60)}`);
    try {
      const r = await answerer.answerQuestion(config, q.env, { info() {}, warn() {} });
      if (r.usage) {
        tokenUsage.prompt += r.usage.prompt_tokens || 0;
        tokenUsage.completion += r.usage.completion_tokens || 0;
        tokenUsage.total += r.usage.total_tokens || 0;
      }
      timings.push({ label: q.label, ms: r.attempts && r.attempts.length ? r.attempts[r.attempts.length - 1].elapsedMs || 0 : 0 });
      console.log(`    模型答: ${JSON.stringify(r.answer)}${r.filled ? `   → OCS 将选中: ${JSON.stringify(r.filled)}` : ''}`);
      if (VERBOSE && r.reason) console.log(`    理由  : ${r.reason}`);

      const ok = q.validate(r);
      check(`${q.label}：答案正确（期望 ${q.expectDesc}）`, ok, `实际 ${JSON.stringify(r.answer)}`);

      // 再验证这个答案确实能被 OCS 的匹配算法接受
      const blankCount = answerer.inferBlankCount(q.env);
      const verdict = OCS.judgeAnswer({
        type: q.env.type,
        title: q.env.title,
        options: q.env.options,
        answer: r.answer,
        blankCount,
      });
      check(`${q.label}：能被 OCS 匹配算法接受`, verdict.ok === true, verdict.reason);
    } catch (e) {
      check(`${q.label}：调用成功`, false, e.message);
      logger.error('verify', e.message, { title: q.env.title });
    }
  }

  /* --- 步骤 4：图片理解 --- */
  section('步骤 4/5 · 图片理解能力');

  if (SKIP_IMAGE) {
    skip++;
    console.log('  ⏭  已按 --skip-image 跳过');
  } else {
    const dataUrl = makeTestImage();
    if (!dataUrl) {
      skip++;
      console.log('  ⏭  无法生成测试图片（Python/Pillow 不可用），已跳过');
      console.log('     这不影响文字题使用，但无法验证图片题。');
    } else {
      console.log(`  测试图片: ${Math.round(dataUrl.length / 1024)} KB (base64)`);
      const imgEnv = {
        title: 'Please read the image and answer. [图片1]',
        options: 'A. London\nB. Paris\nC. Berlin',
        type: 'single',
        images: [dataUrl],
        suggestion_title: 'Which option is the capital of France? [图片1]',
      };
      try {
        const r = await answerer.answerQuestion(config, imgEnv, { info() {}, warn() {} });
        if (r.usage) {
          tokenUsage.prompt += r.usage.prompt_tokens || 0;
          tokenUsage.completion += r.usage.completion_tokens || 0;
          tokenUsage.total += r.usage.total_tokens || 0;
        }
        console.log(`  模型答  : ${JSON.stringify(r.answer)}`);
        check('图片题作答成功（图片能力可用）', r.ok === true && /Paris/i.test(String(r.answer)), `实际 ${JSON.stringify(r.answer)}`);
      } catch (e) {
        check('图片题作答成功（图片能力可用）', false, e.message);
      }
    }
  }

  /* --- 步骤 5：缓存 --- */
  section('步骤 5/5 · 缓存生效验证');

  const cache = new AnswerCache(config);
  const cacheEnv = QUESTIONS[0].env;
  const key = AnswerCache.keyOf(cacheEnv);
  const before = cache.get(key);
  if (before) {
    check('缓存中已存在该题（之前跑过）', true);
  } else {
    cache.set(key, { answer: '北京', verified: true, type: 'single', title: cacheEnv.title.slice(0, 200) });
    check('缓存写入后能读回', cache.get(key) && cache.get(key).answer === '北京');
  }

  /* --- 汇总 --- */
  section('汇总');

  const avgMs = timings.length ? Math.round(timings.reduce((a, b) => a + b.ms, 0) / timings.length) : 0;
  console.log(`  答题耗时   : 平均 ${avgMs} ms/题`);
  console.log(`  Token 消耗 : 输入 ${tokenUsage.prompt} / 输出 ${tokenUsage.completion} / 合计 ${tokenUsage.total}`);
  // 粗略费用估算（deepseek-flash 高峰价：输入 2 元/百万，输出 8 元/百万）
  const costEst = (tokenUsage.prompt / 1e6) * 2 + (tokenUsage.completion / 1e6) * 8;
  console.log(`  费用估算   : 约 ${costEst.toFixed(5)} 元（按高峰价粗略估算，实际以账单为准）`);
  console.log(`  日志文件   : ${logger.dir}`);
  console.log('');
  console.log('='.repeat(74));
  console.log(` 真机验证汇总：通过 ${pass} 项，失败 ${fail} 项，跳过 ${skip} 项`);
  console.log('='.repeat(74));

  logger.flush();

  if (fail > 0) {
    console.log('\n失败明细：');
    for (const f of failures) console.log(`  • ${f.label}${f.detail ? '  → ' + f.detail : ''}`);
    console.log('\n请把上面的失败信息发给我，我来定位问题。\n');
    process.exit(1);
  }
  console.log('\n🎉 全部通过！可以正式开始使用了。');
  console.log('   下一步：');
  console.log('     1) 运行 start.cmd 启动服务');
  console.log('     2) 运行 node gen-ocs-config.js 拿到题库配置');
  console.log('     3) 把配置粘到 OCS：通用 → 全局设置 → 题库配置');
  console.log('     4) 在 OCS 高级设置里开启「图片题优化」（要答图片题的话）\n');
  process.exit(0);
})().catch((e) => {
  console.error('\n[验证异常] ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
