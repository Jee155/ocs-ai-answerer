'use strict';
/**
 * ocs-match.js —— OCS 答案匹配算法移植（用于「答案自检」，零依赖）
 * =====================================================================
 * 本文件中除 findBestMatch/compareTwoStrings（Dice 系数，等价替代 OCS 使用的
 * string-similarity 库）外，其余函数均逐字移植自 OCS 官方脚本：
 *      ocs.user.js v5.1.0  (https://cdn.ocsjs.com/ocs.user.js)
 *
 * 为什么需要这个文件？
 *   实测证明（见 ocs-docs-reference/test-answer-format.js）：
 *   OCS 的 answerNormalizedMatch 判断的是「答案.includes(选项)」，
 *   因此模型返回「选项字母 A/C」会 100% 匹配失败，必须返回「选项原文」。
 *   本模块让中转服务在返回答案前先自检一遍，不通过的答案自动重问或放弃，
 *   避免把错误答案回填到答题页面。
 *
 * 纯函数，无副作用，可被 Node 服务与测试脚本共用。
 */

/* ------------------------- Dice 系数（等价于 string-similarity） ------------------------- */

function compareTwoStrings(first, second) {
  first = first.replace(/\s+/g, '');
  second = second.replace(/\s+/g, '');
  if (first === second) return 1;
  if (first.length < 2 || second.length < 2) return 0;
  const firstBigrams = new Map();
  for (let i = 0; i < first.length - 1; i++) {
    const bigram = first.substring(i, i + 2);
    firstBigrams.set(bigram, (firstBigrams.get(bigram) || 0) + 1);
  }
  let intersectionSize = 0;
  for (let i = 0; i < second.length - 1; i++) {
    const bigram = second.substring(i, i + 2);
    const count = firstBigrams.get(bigram) || 0;
    if (count > 0) {
      firstBigrams.set(bigram, count - 1);
      intersectionSize++;
    }
  }
  return (2.0 * intersectionSize) / (first.length + second.length - 2);
}

function findBestMatch(mainString, targetStrings) {
  const ratings = targetStrings.map((target) => ({
    target,
    rating: compareTwoStrings(mainString, target),
  }));
  let bestMatch = { rating: 0, target: '' };
  let bestMatchIndex = -1;
  for (let i = 0; i < ratings.length; i++) {
    if (ratings[i].rating > bestMatch.rating) {
      bestMatch = ratings[i];
      bestMatchIndex = i;
    }
  }
  return { ratings, bestMatch, bestMatchIndex };
}

const stringSimilarity = { compareTwoStrings, findBestMatch };

/* ------------------------- OCS 原始工具函数 ------------------------- */

const ANSWER_SEPARATORS = ['===', '#', '---', '###', '|', ';', '；'];

const CORRECT_WORDS = ["是", "对", "正确", "确定", "√", "对的", "是的", "正确的", "true", "True", "T", "yes", "1"];
const INCORRECT_WORDS = ["非", "否", "错", "错误", "×", "X", "错的", "不对", "不正确的", "不正确", "不是", "不是的", "false", "False", "F", "no", "0"];

function clearString(str, ...exclude) {
  exclude.push(...["①②③④⑤⑥⑦⑧⑨"]);
  return str.trim().toLocaleLowerCase().replace(RegExp(`[^\\u2E80-\\u9FFFA-Za-z0-9${exclude.join("")}]*`, "g"), "");
}

function normalizeString(str) {
  return clearString(
    str
      .replace(/[，。！？；：""''、（）【】《》\s]/g, "")
      .replace(/[,.\-!?;:'"()[\]<>]/g, "")
      .replace(/[ａ-ｚＡ-Ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248))
      .replace(/％/g, "%")
  );
}

function removeRedundant(str) {
  return (str == null ? void 0 : str.trim()
    .replace(/^[A-Z]{1}[^A-Za-z0-9⺀-鿿]+([A-Za-z0-9⺀-鿿]+)/, "$1")
    .replace(/^[A-Z]{1}([⺀-鿿][A-Za-z0-9⺀-鿿]*)/, "$1")) || "";
}

function isProgramAnswer(answer) {
  const code = (answer != null ? answer : "").trim();
  if (!code) return false;
  if (!/[;|；]/.test(code)) return false;
  let score = 0;
  const strong = [
    /#include\s*[<"]/, /#define\s+\w/, /#!\//,
    /\b(?:int|void|float|double|char|long|short)\s+main\s*\(/,
    /\bfunction\s+\w+\s*\(/, /\bdef\s+\w+\s*\(/,
    /\bpublic\s+(?:class|static|void|int|float|double|String|final)\b/,
    /\bprivate\s+(?:class|static|void|int|float|double|String|final)\b/,
    /\bprotected\s+(?:class|static|void|int|float|double|String|final)\b/,
    /\bprintf\s*\(/, /\bscanf\s*\(/, /\bcout\s*<</, /\bcin\s*>>/,
    /System\.out\./, /console\.log\s*\(/,
    /\bpackage\s+[\w.]+\s*;/, /\bimport\s+[\w.*]+\s*;/, /\bclass\s+\w+\s*\{/,
  ];
  const medium = [
    /\bfor\s*\(/, /\bwhile\s*\(/, /\bif\s*\(/, /\belse\b/, /\breturn\b/,
    /\b(?:let|const|var)\s+\w+\s*=/,
    /\bprint\s*\(/, /\bputs\s*\(/, /\bmain\s*\(/,
  ];
  for (const re of strong) if (re.test(code)) score += 3;
  for (const re of medium) if (re.test(code)) score += 1;
  if (/\{/.test(code) && /\}/.test(code)) score += 1;
  if (/;/.test(code)) score += 1;
  return score >= 2;
}

function splitAnswer(answer, separators = ANSWER_SEPARATORS) {
  answer = answer.trim();
  if (answer.length === 0) return [];
  separators = separators.length === 0 ? ANSWER_SEPARATORS : separators;
  separators = separators.filter((el) => el.trim().length > 0);
  if (isProgramAnswer(answer)) {
    separators = separators.filter((el) => el !== ";" && el !== "|" && el !== "；");
  }
  try {
    const json = JSON.parse(answer);
    if (Array.isArray(json)) {
      return json.map(String).map((el) => el.trim()).filter((el) => el.length > 0);
    }
  } catch {
    for (const sep of separators) {
      if (answer.split(sep).length > 1) {
        return answer.split(sep).map((el) => el.trim()).filter((el) => el.length > 0);
      }
    }
  }
  return [answer];
}

function answerNormalizedMatch(answers, options) {
  const _answers = answers.map(removeRedundant).map(normalizeString);
  const _options = options.map(removeRedundant).map(normalizeString);
  return _answers.length !== 0
    ? _options.map((opt, i) => {
        let level = 0;
        if (opt) {
          for (const ans of _answers) {
            if (ans === opt) { level = 2; break; }
            else if (ans.includes(opt)) { level = 1; }
          }
        }
        return { opt, original: options[i], level };
      })
        .filter(({ level }) => level > 0)
        .sort((a, b) => b.level - a.level)
        .map(({ original }) => original)
    : [];
}

function answerSimilar(answers, options) {
  const _answers = answers.map(removeRedundant).map((a) => clearString(a));
  const _options = options.map(removeRedundant).map((o) => clearString(o));
  return _answers.length !== 0
    ? _options.map((option) => {
        if (option.trim() === "") return { rating: 0, target: "" };
        return stringSimilarity.findBestMatch(option, _answers).bestMatch;
      })
    : _options.map(() => ({ rating: 0, target: "" }));
}

/* ------------------------- OCS 题型解析器（移植） ------------------------- */

function resolveSingle(answers, options, separators = ANSWER_SEPARATORS) {
  const allAnswer = answers.map((a) => splitAnswer(a, separators)).flat();
  const optionStrings = options.map(removeRedundant);
  const normalizedResult = answerNormalizedMatch(allAnswer, optionStrings);
  if (normalizedResult.length) {
    const index = optionStrings.findIndex((opt) => opt === normalizedResult[0]);
    if (index !== -1) return { finish: true, option: options[index], via: 'normalized' };
  }
  const ratings = answerSimilar(allAnswer, optionStrings);
  let bestIndex = -1;
  let bestRating = 0;
  ratings.forEach((r, i) => {
    if (r.rating > bestRating) { bestRating = r.rating; bestIndex = i; }
  });
  if (bestIndex !== -1 && bestRating > 0.6) {
    return { finish: true, option: options[bestIndex], rating: bestRating, via: 'similar' };
  }
  return { finish: false };
}

function resolveMultiple(resultAnswers, options, separators = ANSWER_SEPARATORS) {
  const optionStrings = options.map(removeRedundant);
  const groups = [];
  for (let i = 0; i < resultAnswers.length; i++) {
    const answers = splitAnswer(String(resultAnswers[i]).trim(), separators);
    const group = { options: [], answers: [], ratings: [] };
    const normalizedOptions = answerNormalizedMatch(answers, optionStrings);
    for (const opt of normalizedOptions) {
      const idx = optionStrings.indexOf(opt);
      if (idx === -1) continue;
      const matchedAns = answers.find((a) => {
        const na2 = normalizeString(removeRedundant(a));
        const no2 = normalizeString(removeRedundant(opt));
        return na2 === no2 || na2.includes(no2);
      });
      if (!matchedAns) continue;
      group.options.push(options[idx]);
      group.answers.push(matchedAns);
      const na = normalizeString(removeRedundant(matchedAns));
      const no = normalizeString(removeRedundant(opt));
      group.ratings.push(na === no ? 1 : 0.8);
    }
    groups.push(group);
  }
  let best = { options: [], answers: [], ratings: [] };
  for (const g of groups) if (g.options.length > best.options.length) best = g;
  if (best.options.length > 0) return { finish: true, options: best.options, plainOptions: best.options };
  return { finish: false };
}

function matches(target, words) {
  return words.some(
    (word) => clearString(removeRedundant(word), "√", "×") === clearString(removeRedundant(target), "√", "×")
  );
}

function isJudgementOptions(options) {
  if (options.length !== 2) return false;
  const hasCorrect = options.some((opt) => matches(opt, CORRECT_WORDS));
  const hasIncorrect = options.some((opt) => matches(opt, INCORRECT_WORDS));
  return hasCorrect && hasIncorrect;
}

function resolveJudgement(answerGroups, options) {
  for (const answers of answerGroups) {
    const answerShowCorrect = answers.find((a) => matches(a, CORRECT_WORDS));
    const answerShowIncorrect = answers.find((a) => matches(a, INCORRECT_WORDS));
    if (answerShowCorrect || answerShowIncorrect) {
      for (const option of options) {
        const textShowCorrect = matches(option, CORRECT_WORDS);
        const textShowIncorrect = matches(option, INCORRECT_WORDS);
        if (answerShowCorrect && textShowCorrect) return { finish: true, option };
        if (answerShowIncorrect && textShowIncorrect) return { finish: true, option };
      }
      return { finish: false };
    }
  }
  return { finish: false };
}

function resolveCompletion(answerGroups, blankCount, separators = ANSWER_SEPARATORS) {
  for (const answers of answerGroups) {
    let ans = answers.filter((a) => a);
    if (ans.length === 1) ans = splitAnswer(ans[0], separators);
    if (ans.length !== 0 && (ans.length === blankCount || blankCount === 1)) {
      if (ans.length === blankCount) return { finish: true, answers: ans };
      else if (blankCount === 1) return { finish: true, answers: [ans.join(" ")] };
    }
  }
  return { finish: false };
}

/* ------------------------- 供中转服务使用的高层校验接口 ------------------------- */

/**
 * 模拟 OCS 客户端拿到答案后的处理过程，判断这个答案「能不能被成功回填」。
 *
 * @param {object} p
 * @param {string} p.type        OCS 题型：single | multiple | judgement | completion | unknown
 * @param {string} p.title       题干
 * @param {string} p.options     选项原文，换行分隔（OCS 传入的原始格式）
 * @param {string} p.answer      模型给出的答案（本次要校验的字符串）
 * @param {number} [p.blankCount] 填空题空数（OCS 对填空题用空行表示，需在外部先数出来）
 * @returns {{ok:boolean, kind:string, filled:string|string[], reason:string}}
 */
function judgeAnswer({ type, title, options, answer, blankCount }) {
  const t = String(type || 'unknown').toLowerCase();
  const optionList = String(options || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  if (answer === undefined || answer === null || String(answer).trim() === '') {
    return { ok: false, kind: t, filled: '', reason: '答案为空' };
  }
  const ans = String(answer).trim();

  if (t === 'single') {
    if (optionList.length === 0) return { ok: false, kind: t, filled: '', reason: '无选项，无法校验' };
    const r = resolveSingle([ans], optionList);
    return r.finish
      ? { ok: true, kind: t, filled: r.option, reason: '选项匹配成功(' + r.via + ')' }
      : { ok: false, kind: t, filled: '', reason: '答案无法匹配任何选项（OCS 会跳过不填）' };
  }

  if (t === 'multiple') {
    if (optionList.length === 0) return { ok: false, kind: t, filled: '', reason: '无选项，无法校验' };
    const r = resolveMultiple([ans], optionList);
    if (!r.finish) return { ok: false, kind: t, filled: '', reason: '答案无法匹配任何选项（OCS 会跳过不填）' };
    const parts = splitAnswer(ans);
    return {
      ok: true,
      kind: t,
      filled: r.options,
      reason: `匹配到 ${r.options.length} 项（模型给出 ${parts.length} 项）`,
    };
  }

  if (t === 'judgement') {
    if (optionList.length === 0) {
      // 有些平台判断题不给选项，退化为同义词判断
      const ok = matches(ans, CORRECT_WORDS) || matches(ans, INCORRECT_WORDS);
      return ok
        ? { ok: true, kind: t, filled: ans, reason: '判断题同义词命中（无选项可校验）' }
        : { ok: false, kind: t, filled: '', reason: '判断题答案不在同义词表中' };
    }
    const r = resolveJudgement([[ans]], optionList);
    return r.finish
      ? { ok: true, kind: t, filled: r.option, reason: '判断题匹配成功' }
      : { ok: false, kind: t, filled: '', reason: '判断题答案与选项对不上（OCS 会跳过不填）' };
  }

  if (t === 'completion') {
    // 填空的空数来源（按优先级）：
    //   1. 外部显式传入的 blankCount（由 OCS 传来的空行数或题干空位数推断）
    //   2. options 里的空行数
    //   3. 兜底 1
    let blanks = Number(blankCount) > 0 ? Number(blankCount) : 0;
    if (!blanks) blanks = countBlankLines(options);
    const blankCountFinal = blanks > 0 ? blanks : 1;
    const r = resolveCompletion([[ans]], blankCountFinal, ANSWER_SEPARATORS);
    if (r.finish) {
      return { ok: true, kind: t, filled: r.answers, reason: `填空 ${r.answers.length} 空匹配成功` };
    }
    const parts = splitAnswer(ans);
    return {
      ok: false,
      kind: t,
      filled: '',
      reason: `答案被切成 ${parts.length} 段，但题目判定为 ${blankCountFinal} 空`,
    };
  }

  // unknown / 其他：无法校验，交给 OCS 自行判断
  return { ok: true, kind: t || 'unknown', filled: ans, reason: '未知题型，跳过校验' };
}

/**
 * 数出「空行数」，用于推断填空题空数。
 * OCS 对填空题会把 options 传成若干空行（或空字符串）。
 */
function countBlankLines(options) {
  if (options === undefined || options === null) return 0;
  const s = String(options);
  if (s.trim() === '') {
    // 全是空白：按行数算
    if (s === '') return 0;
    return s.split('\n').length;
  }
  return s.split('\n').filter((line) => line.trim() === '').length;
}

/**
 * 把模型的答案规整成「最适合 OCS 回填」的形式。
 * - multiple：把数组答案用 # 连接
 * - judgement：把 true/false/1/0 这类映射成 正确/错误
 */
function normalizeAnswerForOCS(type, answer) {
  if (answer === undefined || answer === null) return '';
  let ans = answer;
  if (Array.isArray(ans)) ans = ans.map((s) => String(s).trim()).filter(Boolean).join('#');
  ans = String(ans).trim();
  const t = String(type || '').toLowerCase();
  if (t === 'judgement') {
    const lower = ans.toLowerCase();
    if (['true', 'yes', 't', '1', '√', '对', '是', '正确'].includes(lower)) {
      if (matches(ans, CORRECT_WORDS)) ans = '正确';
    }
  }
  return ans;
}

module.exports = {
  // 常量
  ANSWER_SEPARATORS,
  CORRECT_WORDS,
  INCORRECT_WORDS,
  // OCS 原始函数
  compareTwoStrings,
  findBestMatch,
  clearString,
  normalizeString,
  removeRedundant,
  splitAnswer,
  isProgramAnswer,
  answerNormalizedMatch,
  answerSimilar,
  resolveSingle,
  resolveMultiple,
  resolveJudgement,
  resolveCompletion,
  matches,
  isJudgementOptions,
  countBlankLines,
  // 高层接口
  judgeAnswer,
  normalizeAnswerForOCS,
};
