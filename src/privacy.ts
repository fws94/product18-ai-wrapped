import { extraSignal } from './settings.js';
import { WrappedError, type Signals } from './model.js';

const patterns: [string, RegExp][] = [
  ['凭据', /(?:sk-|ghp_|github_pat_|AIza|xox[baprs]-|AKIA)[\w-]{2,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/iu],
  ['邮箱', /[^\s@<>]{1,80}@[a-z0-9.-]+\.[a-z]{2,}/iu],
  ['电话', /(?:\+[\d][\d ()-]{6,17}\d|(?<!\d)(?:86[- ]?)?1[3-9]\d(?:[ -]?\d){8}(?!\d))/u],
  ['内网地址', /(?:^|[^\d])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168|127\.\d{1,3}|169\.254)\.\d{1,3}\.\d{1,3}|(?:fe80|fd[0-9a-f]{2}):/iu],
  ['路径', /\/(?:Users|home|private|tmp|var|root|opt|Volumes|mnt|etc|Applications)\/|~\/|[a-z]:[\\/]|\\\\[\w.-]+\\/iu],
  ['链接', /(?:https?|file|ftp):\/\/|www\./iu],
];

function normalized(text: string) {
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase();
}

/** Only return a location and category. Do not echo the offending string in an error. */
export function lint(text: string, terms: string[], field: string) {
  const check = normalized(text);
  for (const [label, pattern] of patterns) {
    if (pattern.test(check)) throw new WrappedError('privacy_blocked', `${field} · ${label}`);
  }
  if (terms.some(term => term.trim() && check.includes(normalized(term.trim())))) {
    throw new WrappedError('privacy_blocked', `${field} · 自定义词`);
  }
}

// From the transient human message only keep membership of fixed, non-identifying
// categories. Even a frequently repeated arbitrary prefix must not become share copy.
const openings = [
  '用大白话讲讲', '帮我改得更简洁', '先别写代码', '换个角度', '请帮我', '帮我看看',
  '帮我', '再试一次', '怎么做', '为什么', '能不能', '麻烦你', '谢谢', '继续', '不对', '重来',
  'please', 'could you', 'can you', 'thank you', 'try again',
];
const topics: [string, RegExp][] = [
  ['语言翻译', /翻译|译成|translate|translation/u],
  ['代码调试', /代码|调试|报错|重构|单测|测试|debug|\bcode\b|\bbug\b/u],
  ['文字润色', /改写|文章|润色|文案|写作|简洁|rewrite/u],
  ['知识学习', /调研|查资料|研究|讲讲|解释|原理|为什么|学习|explain/u],
  ['方案梳理', /规划|方案|计划|排期|\bplan\b/u],
  ['日常生活', /旅行|菜谱|晚饭|健身|电影|餐厅/u],
];
export function signals(text: string): Signals {
  const input = normalized(text).replace(/```[^]*?(?:```|$)/gu, ' ')
    .replace(/<[^>\n]*>/gu, ' ').trim();
  return {
    polite: extraSignal('polite', input) || /谢谢|感谢|多谢|麻烦|辛苦|请(?!求|假|款)|\b(?:please|thanks?|thank you)\b/u.test(input),
    correction: extraSignal('correction', input) || /不对|错了|重来|别乱改|再试一次|搞错|不是这个|\b(?:wrong|try again|incorrect)\b/u.test(input),
    opening: openings.find(prefix => input.startsWith(prefix)),
    topic: topics.find(([, rule]) => rule.test(input))?.[0],
  };
}

export function escapeHTML(text: string | number) {
  const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(text).replace(/[&<>"']/g, ch => map[ch]);
}
