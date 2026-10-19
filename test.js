'use strict';
/**
 * test.js —— 离线自检（不需要 API Key）
 * =====================================================================
 * 验证三件事：
 *   1. ocs-match.js 移植的 OCS 算法行为与官方一致
 *   2. answerer.js 的提示词/解析/答案规整逻辑正确
 *   3. 缓存键、配置加载等基础功能正常
 *
 * 运行：node test.js
 */

const path = require('path');
const OCS = require('./ocs-match');
const answerer = require('./answerer');
const store = require('./store');

let pass = 0;
let fail = 0;
const failures = [];

function check(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
    console.log(`  ✅ ${label}`);
  } else {
    fail++;
    failures.push({ label, actual: a, expected: e });
    console.log(`  ❌ ${label}`);
    console.log(`       实际: ${a}`);
    console.log(`       期望: ${e}`);
  }
}

function checkTrue(label, cond, detail) {
  if (cond) {
    pass++;
    console.log(`  ✅ ${label}`);
  } else {
    fail++;
    failures.push({ label, actual: String(detail), expected: '真值' });
    console.log(`  ❌ ${label}  ${detail ? '→ ' + detail : ''}`);
  }
}

function section(title) {
  console.log('\n' + '─'.repeat(72));
  console.log(' ' + title);
  console.log('─'.repeat(72));
}

/* ==================== 1. OCS 算法移植正确性 ==================== */

section('1. OCS 算法移植正确性');

console.log('\n[1.1] removeRedundant 剥离选项前缀');
check('A. 苹果 → 苹果', OCS.removeRedundant('A. 苹果'), '苹果');
check('A.苹果 → 苹果', OCS.removeRedundant('A.苹果'), '苹果');
check('A）苹果 → 苹果', OCS.removeRedundant('A）苹果'), '苹果');
check('C. 橘子 → 橘子', OCS.removeRedundant('C. 橘子'), '橘子');
check('A. 10 → 10', OCS.removeRedundant('A. 10'), '10');
check('A. T → T', OCS.removeRedundant('A. T'), 'T');
check('无前缀保持原样', OCS.removeRedundant('苹果'), '苹果');

console.log('\n[1.2] splitAnswer 分隔符切分');
check('# 切分', OCS.splitAnswer('张三#李四#王五'), ['张三', '李四', '王五']);
check('--- 切分', OCS.splitAnswer('张三---李四'), ['张三', '李四']);
check('=== 切分', OCS.splitAnswer('甲===乙'), ['甲', '乙']);
check('单值不切', OCS.splitAnswer('苹果'), ['苹果']);
check('空值', OCS.splitAnswer(''), []);
check('JSON 数组', OCS.splitAnswer('["甲","乙"]'), ['甲', '乙']);

console.log('\n[1.3] 单选：选项原文可用、字母不可用（核心结论）');
const opts4 = ['A. 苹果', 'B. 香蕉', 'C. 橘子', 'D. 葡萄'];
check('返回原文 橘子 → C. 橘子', OCS.resolveSingle(['橘子'], opts4).option, 'C. 橘子');
check('返回带前缀 A. 苹果 → A. 苹果', OCS.resolveSingle(['A. 苹果'], opts4).option, 'A. 苹果');
checkTrue('返回字母 C → 匹配失败（符合 OCS 真实行为）', OCS.resolveSingle(['C'], opts4).finish === false);
checkTrue('返回字母 A → 匹配失败', OCS.resolveSingle(['A'], opts4).finish === false);

console.log('\n[1.4] 单选：答案含干扰（A. 10 与答案 10）');
const opts10 = ['A. 10', 'B. 20', 'C. 30', 'D. 40'];
check('返回 10 → A. 10', OCS.resolveSingle(['10'], opts10).option, 'A. 10');

console.log('\n[1.5] 多选：原文用 # 连接可用，字母不可用');
check('苹果#橘子 → 两项', OCS.resolveMultiple(['苹果#橘子'], opts4).options, ['A. 苹果', 'C. 橘子']);
check('A. 苹果#C. 橘子 → 两项', OCS.resolveMultiple(['A. 苹果#C. 橘子'], opts4).options, ['A. 苹果', 'C. 橘子']);
checkTrue('A#C → 匹配失败', OCS.resolveMultiple(['A#C'], opts4).finish === false);

console.log('\n[1.6] 判断题同义词表');
const jOpts = ['正确', '错误'];
for (const w of ['正确', '对', '是', '√', 'T', 'true', 'yes', '1']) {
  checkTrue(`正确答案词 "${w}" → 正确`, OCS.resolveJudgement([[w]], jOpts).option === '正确', `得到 ${OCS.resolveJudgement([[w]], jOpts).option}`);
}
for (const w of ['错误', '错', '否', '×', 'F', 'false', 'no', '0']) {
  checkTrue(`错误答案词 "${w}" → 错误`, OCS.resolveJudgement([[w]], jOpts).option === '错误', `得到 ${OCS.resolveJudgement([[w]], jOpts).option}`);
}
check('选项 A. 对/B. 错 + 答案 对', OCS.resolveJudgement([['对']], ['A. 对', 'B. 错']).option, 'A. 对');

console.log('\n[1.7] 填空题：空数必须匹配');
check('三空 # 连接', OCS.resolveCompletion([['张三#李四#王五']], 3).answers, ['张三', '李四', '王五']);
check('三空 --- 连接', OCS.resolveCompletion([['张三---李四---王五']], 3).answers, ['张三', '李四', '王五']);
check('单空', OCS.resolveCompletion([['张三']], 1).answers, ['张三']);
checkTrue('三空只给两段 → 失败', OCS.resolveCompletion([['张三#李四']], 3).finish === false);

console.log('\n[1.8] 空/异常输入必须安全（不填而不是乱填）');
for (const bad of ['', '   ', '不知道', '无法确定', 'undefined', 'null']) {
  checkTrue(`单选 "${bad}" → 不填`, OCS.resolveSingle([bad], opts4).finish === false);
  checkTrue(`多选 "${bad}" → 不填`, OCS.resolveMultiple([bad], opts4).finish === false);
  checkTrue(`判断 "${bad}" → 不填`, OCS.resolveJudgement([[bad]], jOpts).finish === false);
}

/* ==================== 2. 高层校验接口 judgeAnswer ==================== */

section('2. judgeAnswer 答案自检接口');

check('单选正确 → ok', OCS.judgeAnswer({ type: 'single', options: opts4.join('\n'), answer: '橘子' }).ok, true);
check('单选字母 → 不 ok', OCS.judgeAnswer({ type: 'single', options: opts4.join('\n'), answer: 'C' }).ok, false);
check('单选空 → 不 ok', OCS.judgeAnswer({ type: 'single', options: opts4.join('\n'), answer: '' }).ok, false);
check('多选正确 → ok', OCS.judgeAnswer({ type: 'multiple', options: opts4.join('\n'), answer: '苹果#橘子' }).ok, true);
check('判断正确 → ok', OCS.judgeAnswer({ type: 'judgement', options: '正确\n错误', answer: '正确' }).ok, true);
check('填空三空 → ok', OCS.judgeAnswer({ type: 'completion', options: '\n\n', answer: '甲#乙#丙' }).ok, true);
checkTrue('未知题型 → 放行（不阻塞）', OCS.judgeAnswer({ type: 'unknown', options: '', answer: '随便' }).ok === true);
checkTrue('judgeAnswer 返回 filled 便于诊断',
  OCS.judgeAnswer({ type: 'single', options: opts4.join('\n'), answer: '橘子' }).filled === 'C. 橘子');

/* ==================== 3. 答案规整 ==================== */

section('3. normalizeAnswerForOCS 答案规整');

check('数组 → # 连接', OCS.normalizeAnswerForOCS('multiple', ['苹果', '橘子']), '苹果#橘子');
check('判断题 true → 正确', OCS.normalizeAnswerForOCS('judgement', 'true'), '正确');
check('判断题 false → false（交由同义词表处理）', OCS.normalizeAnswerForOCS('judgement', 'false'), 'false');
check('普通字符串去空格', OCS.normalizeAnswerForOCS('single', '  橘子  '), '橘子');
check('null → 空串', OCS.normalizeAnswerForOCS('single', null), '');

/* ==================== 4. 模型输出解析 ==================== */

section('4. parseModelContent 模型输出解析');

check('标准 JSON', answerer.parseModelContent('{"answer":"橘子","reason":"因为C"}').answer, '橘子');
check('带代码围栏', answerer.parseModelContent('```json\n{"answer":"橘子","reason":"x"}\n```').answer, '橘子');
check('前后有多余文字', answerer.parseModelContent('好的，答案是：{"answer":"橘子","reason":"x"} 完毕').answer, '橘子');
check('中文键名 答案', answerer.parseModelContent('{"答案":"橘子"}').answer, '橘子');
check('数组答案', answerer.parseModelContent('["甲","乙"]').answer, '甲#乙');
check('空内容', answerer.parseModelContent('').answer, '');
checkTrue('无法解析时退化取首行', answerer.parseModelContent('橘子\n\n理由：xxx').answer === '橘子');

/* ==================== 5. 填空空数推断 ==================== */

section('5. guessBlankCount 填空空数推断');

check('下划线两空', answerer.guessBlankCount('中国的首都是____，最大的城市是____'), 2);
check('中文括号三空', answerer.guessBlankCount('（ ）（ ）（ ）'), 3);
check('无空位默认 1', answerer.guessBlankCount('请简述牛顿第一定律'), 1);

/* ==================== 6. 提示词关键约束 ==================== */

section('6. 提示词是否包含关键约束');

const sysPrompt = answerer.buildSystemPrompt();
checkTrue('要求输出 json', /json/i.test(sysPrompt));
checkTrue('要求逐字一致', sysPrompt.includes('逐字一致') || sysPrompt.includes('完全一致'));
checkTrue('多选用 # 连接', sysPrompt.includes('#'));
checkTrue('不知道要留空', sysPrompt.includes('空字符串'));
checkTrue('禁止写字母序号', sysPrompt.includes('字母') || sysPrompt.includes('序号'));

/* ==================== 7. 缓存键 ==================== */

section('7. AnswerCache 缓存键');

const envA = { title: '中国首都是哪里', options: 'A. 北京\nB. 上海', type: 'single', images: [] };
const envB = { title: '中国首都是哪里', options: 'A. 北京\nB. 上海', type: 'single', images: [] };
const envC = { title: '中国首都是哪里', options: 'A. 北京\nB. 上海', type: 'single', images: ['data:image/png;base64,AAA'] };
const envD = { title: '中国首都是哪里 ', options: 'A. 北京\nB. 上海', type: 'single', images: [] };
check('相同题目键相同', store.AnswerCache.keyOf(envA) === store.AnswerCache.keyOf(envB), true);
check('含图与不含图键不同', store.AnswerCache.keyOf(envA) !== store.AnswerCache.keyOf(envC), true);
check('尾部空格不影响键', store.AnswerCache.keyOf(envA) === store.AnswerCache.keyOf(envD), true);
checkTrue('键为 40 位 sha1', /^[0-9a-f]{40}$/.test(store.AnswerCache.keyOf(envA)));

/* ==================== 8. 配置加载与 Key 检测 ==================== */

section('8. 配置加载与 API Key 占位符检测');

check('空串视为未配置', store.isPlaceholderKey(''), true);
check('模板文字视为未配置', store.isPlaceholderKey('在这里填入你的 DeepSeek API Key'), true);
check('说明性文字视为未配置', store.isPlaceholderKey('请替换成你的真实key请替换成你的真实key'), true);
check('xxxx 占位视为未配置', store.isPlaceholderKey('sk-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'), true);
check('过短视为未配置', store.isPlaceholderKey('sk-abc'), true);
check('正常形态 Key 视为已配置', store.isPlaceholderKey('sk-7f3a9b2c4d5e6f8a1b2c3d4e5f6a7b8c'), false);

let cfg;
try {
  cfg = store.loadConfig(path.join(__dirname, 'config.example.json'));
  checkTrue('能加载 config.example.json', !!cfg);
  check('默认模型回落/读取正确', cfg.api.model, 'deepseek-flash');
  check('默认端口', cfg.server.port, 8788);
  checkTrue('未填写的模板 Key 被识别为占位符', store.isPlaceholderKey(cfg.api.apiKey));
} catch (e) {
  check('加载 config.example.json', '异常: ' + e.message, '成功');
}

/* ==================== 汇总 ==================== */

console.log('\n' + '='.repeat(72));
console.log(` 离线自检汇总：通过 ${pass} 项，失败 ${fail} 项，共 ${pass + fail} 项`);
console.log('='.repeat(72));

if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) {
    console.log(`  • ${f.label}\n      实际: ${f.actual}\n      期望: ${f.expected}`);
  }
  process.exit(1);
} else {
  console.log('\n✅ 全部通过。算法移植与核心逻辑无误，可以填 Key 进行联网实测。\n');
  process.exit(0);
}
