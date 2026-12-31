import test from 'node:test';
import assert from 'node:assert/strict';
import { sample, zone } from './helpers.mjs';
import { pages, summarize, persona } from '../dist/stats.js';
import { compose } from '../dist/cards.js';
import { defaults } from '../dist/model.js';
import { lint, signals } from '../dist/privacy.js';
import { plain } from '../dist/html.js';
import { demo } from '../dist/demo.js';

const reportText = r => [...r.cards.map(c => plain(c.markup)), r.xhs, r.wechat].join('\n');

test('T10a/b/c and thresholds use only human activity, not the presence of telemetry', () => {
  const zero = sample(0, 0);
  const few = sample(6, 2);
  assert.deepEqual(pages(zero, true), []);
  assert.deepEqual(pages(few, false), []);
  assert.deepEqual(pages(few, true), ['mini']);
  assert.deepEqual(pages(sample(40, 2), false), []);
  assert.deepEqual(pages(sample(9, 9), false), []);
  assert.deepEqual(pages(sample(10, 3), false), ['P1', 'P2', 'P8']);
  const s = sample(15, 15);
  const r = compose(s, defaults, false, []);
  assert.equal(s.span, 15);
  assert.deepEqual(r.cards.map(c => c.id), ['P1', 'P2', 'P8']);
  assert.match(plain(r.cards[1].markup), /文字账单/);
  assert.equal(persona(s).axes.length, 4);
  assert.doesNotMatch(reportText(r), /Token|缓存|模型调用|工具调用|开场白|¥|\$/);
  assert.deepEqual(pages(sample(29, 10), true), ['P1', 'P2', 'P8']);
  assert.deepEqual(pages(sample(30, 10), false), ['P1', 'P2', 'P4', 'P8']);
  assert.equal(compose(few, defaults, true, []).cards[0].id, 'mini');
});

test('T11 switches change the visible dates, times, topics and repeated phrases in all outputs', () => {
  const stats = summarize(demo(2026), 2026, zone);
  const text = reportText(compose(stats, defaults, false, []));
  assert.match(text, /10 月 8 日/);
  assert.match(text, /2026\.10\.02/);
  assert.match(text, /02:40/);
  assert.match(text, /请帮我/);
  assert.match(text, /代码调试/);
  const hidden = reportText(compose(stats, { keyword: '远航', hideExactDates: true,
    hideLateNightTime: true, hideCatchphrases: true, hideTopics: true }, false, []));
  assert.doesNotMatch(hidden, /\d+ 月 \d+ 日|\d{4}\.\d\d\.\d\d|\d\d:\d\d|请帮我|代码调试|用大白话讲讲/);
  assert.match(hidden, /远航/);
  assert.match(hidden, /我的提问习惯/);
  assert.match(hidden, /2026\.10 – 2026\.12/);
  assert.equal(persona(stats).axes.length, 5);
  assert.throws(() => compose(stats, defaults, false, ['测试词', '代码调试']),
    { code: 'privacy_blocked', field: '小红书配文 · 自定义词' });
  assert.throws(() => compose(stats, { ...defaults, keyword: '远航' }, false, ['远航']),
    { code: 'privacy_blocked', field: '年度封面 · 自定义词' });
});

test('T11 common sensitive data is blocked on the final surface, with a field and no raw match in the error', () => {
  for (const value of ['sk-test-dummy', 'ghp_example', 'github_pat_example', 'AIzaexample',
    'xoxb-example', 'AKIAEXAMPLE', '-----BEGIN PRIVATE KEY-----', 'demo@example.invalid',
    '13800138000', '+1 (202) 555-0104', '192.168.1.1', '172.18.0.10', '10.0.0.5',
    '/Users/synthetic/path', '/home/synthetic', 'C:\\Users\\example', 'ＮＡＭＥ', 'sk-\u200bexample']) {
    assert.throws(() => lint(value, ['name'], '卡片'), e =>
      e.code === 'privacy_blocked' && e.field.startsWith('卡片') && !JSON.stringify(e).includes(value));
  }
  const secret = 'sk-test-dummy';
  const raw = sample(30, 6, 2026, `请帮我 ${secret} /Users/user/private`);
  assert.doesNotMatch(reportText(compose(raw, defaults, false, [])), /sk-test|\/Users|private/);
  const injected = { ...raw, phrases: [[secret, 30]] };
  assert.throws(() => compose(injected, defaults, false, []), { code: 'privacy_blocked' });
  assert.throws(() => compose(raw, { ...defaults, keyword: '<b>' }, false, []), { code: 'invalid_arguments' });
});

test('only matching openings repeated 3+ times qualify and shares never include arbitrary strings', () => {
  assert.equal(signals('my private line').opening, undefined);
  assert.equal(signals('please explain').polite, true);
  assert.equal(signals('request').polite, false);
  assert.equal(signals('请求').polite, false);
  assert.equal(signals('try again').correction, true);
  const r = compose(sample(30, 6, 2026, 'SYNTHETIC_NEVER_EXPORT'), defaults, false, []);
  assert.doesNotMatch(reportText(r), /SYNTHETIC|最常用的开场白/);
  assert.match(reportText(r), /我的提问习惯/);
});

test('the same report is deterministic, with dynamic titles and exactly 3 WeChat lines', () => {
  const s = summarize(demo(2027), 2027, zone);
  const r = compose(s, defaults, false, []);
  assert.deepEqual(r, compose(s, defaults, false, []));
  assert.match(reportText(r), /YOUR 2027 AI PERSONA/);
  assert.match(reportText(r), /2028 上上签/);
  assert.match(r.xhs, /#2027年度总结/);
  assert.doesNotMatch(reportText(r), /2026|全网|排名|双向奔赴/);
  assert.equal(r.wechat.split('\n').length, 3);
});
