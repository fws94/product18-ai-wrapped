import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { collect, sample, temporary, user, assistant, units, zone } from './helpers.mjs';
import { defaults } from '../dist/model.js';
import { compose } from '../dist/cards.js';
import { plain } from '../dist/html.js';
import { pages, persona, summarize } from '../dist/stats.js';
import { overlap } from '../dist/coverage.js';
import { safeEnhancement, material, letter } from '../dist/letter.js';
import { localRoots, localSources, scan } from '../dist/sources.js';
import { demo } from '../dist/demo.js';

const date = day => new Date(Date.UTC(2026, 0, day)).toISOString();
function coverage(...windows) {
  return { coverage_completeness: 'verified_complete',
    coverage_intervals_json: windows.map(([a,b]) => [date(a), date(b)]) };
}

test('T09 unequal, disjoint, incomplete, too short or misaligned windows forbid comparisons', () => {
  const full = coverage([1,366]);
  const cases = [
    [coverage([1,321]), coverage([1,29])],
    [coverage([1,31]), coverage([336,366])],
    [full, { ...coverage([1,91], [274,366]), coverage_completeness:'known_gaps' }],
    [full, { ...full, coverage_completeness:'unknown' }],
    [full, { ...full, unassigned_timestamp_records:1 }],
    [coverage([1,7]), coverage([1,7])],
    [coverage([1,28]), coverage([1,19])],
    [coverage([1,366]), coverage([1,260], [80,230], [10,230], [330,366])],
  ];
  for (const [a, b] of cases.slice(0,-1)) {
    assert.equal(overlap([a,b], 2026, 'UTC').comparable, false);
  }
  const merged = overlap(cases.at(-1), 2026, 'UTC');
  assert.equal(merged.days, 295);
  assert.equal(merged.comparable, true);
  const clipped = overlap([coverage([-40,10]), coverage([-15,10])], 2026, 'UTC');
  assert.equal(clipped.days, 9);
  assert.equal(clipped.fraction, 1);
});

function paired() {
  const data = collect([
    ...Array.from({length:12}, (_,i) => user(String(i),'请帮我写作',date(i+1))),
    assistant('a','回复',units,date(1)), assistant('b','回复',units,date(3)), assistant('c','回复',units,date(10)),
  ]);
  Object.assign(data.manifests[0], coverage([1,11]));
  data.manifests.push({...data.manifests[0], account_scope:'other', adapter_name:'codex', ...coverage([3,10])});
  data.usage.push({...data.usage[1], source:'codex', account_scope:'other', provider:'openai', model_canonical:'gpt-5.4'});
  return data;
}
test('T09 exact 70% overlap uses common half-open window only, a hidden gap forces independent views', () => {
  const data = paired();
  const s = summarize(data, 2026, 'UTC');
  assert.equal(s.comparison.comparable, true);
  assert.deepEqual(s.distribution, [['Claude',1], ['OpenAI',1]]);
  assert.equal(s.total, 4 * 12000);
  const partner = stats => plain(compose(stats, defaults, false, []).cards.find(c => c.id === 'P5').markup);
  assert.match(partner(s), /共同覆盖 7 天.*Claude 50.0%.*OpenAI 50.0%/);
  for (const status of ['known_gaps', 'unknown', 'retention_truncated']) {
    data.manifests[1].coverage_completeness = status;
    const restricted = summarize(data, 2026, 'UTC');
    assert.deepEqual(restricted.distribution, []);
    assert.doesNotMatch(partner(restricted), /%/);
    assert.match(partner(restricted), /各自统计.*Claude Code.*Codex/);
  }
});

test('T10d per-card thresholds, elapsed days use prompts only, local letter regardless of AI', () => {
  const stats = sample(60,15,2026,'请帮我翻译');
  assert.deepEqual(pages(stats,false,2), ['P1','P2','P3','P4','P5','P8']);
  assert.deepEqual(pages(stats,false), ['P1','P2','P3','P4','P5','P7','P8']);
  assert.deepEqual(pages(sample(50,13),false), ['P1','P2','P3','P4','P8']);
  assert.equal(pages(sample(19,7),false).includes('P3'), false);
  assert.equal(pages(sample(20,7),false).includes('P3'), true);
  assert.equal(pages(sample(20,6),false).includes('P3'), false);
  assert.equal(pages(sample(49,15,2026,'翻译'),false).includes('P5'), false);
  assert.equal(pages(sample(50,15,2026,'翻译'),false).includes('P5'), true);
  assert.equal(pages({...stats, modelCount:2, classified:0},false).includes('P5'), true);
  assert.equal(pages({...stats, tools:20, classified:0},false).includes('P5'), true);
  assert.equal(pages({...stats, tools:19, classified:0},false).includes('P5'), false);
  const activity = Array.from({length:10}, (_,i) => user('u'+i, '你好',date(i+1)));
  assert.ok(!pages(summarize(collect([...activity,assistant('a','回复',units,date(150))]),2026,'UTC'),false).includes('P6'));
  for (const [n,expected] of [[59,false],[60,true]]) {
    const s = summarize(collect([...activity,user('february','您好',date(35)),user('end','您好',date(n))]),2026,'UTC');
    assert.equal(pages(s,false).includes('P6'), expected);
  }
  const text = plain(compose(stats, defaults, false, []).cards.map(c=>c.markup).join(''));
  assert.match(text,/日常陪伴/);
  assert.doesNotMatch(text,/Token|\$|缓存|工具调用|模型调用/);
});

test('T06 amount needs 50% priced components, no estimate or questionnaire added to usage', () => {
  const data = demo(2026);
  const stats = () => summarize(data,2026,zone);
  const total = stats().total;
  for (const measurement_tier of ['text_estimated','self_reported']) data.usage.push({...data.usage[0],measurement_tier});
  assert.equal(stats().total,total);
  const ledger = s => plain(compose(s, {...defaults, supplement:'豆包'}, false, []).cards[1].markup);
  assert.match(ledger(stats()),/豆包（个人自述，未计入统计）.*\$.*价目表.*100.0%/);
  const unpriced = { ...data.usage[0], model_canonical:'unknown', uncached_input_tokens:0, cache_read_tokens:0,
    cache_write_tokens:0, cache_write_breakdown_json:{}, output_tokens:0, total_throughput_tokens:total, unattributed_tokens:total };
  data.usage.push(unpriced);
  assert.equal(stats().coverage,0.5);
  assert.match(ledger(stats()), /\$.*50.0%/);
  data.usage.push(unpriced);
  assert.equal(stats().cost,null);
  assert.doesNotMatch(ledger(stats()), /\$|¥/);
});

test('32 reachable titles, 10 different local letters, three tones, no clichés, safe personalization', () => {
  const s = sample(100,20);
  const personaNames = new Set(), letters = new Set();
  for (const variant of [{night:35},{longest:10},{toolTypes:3},{average:90},{peakCount:40},{days:61},{average:8},{}]) {
    for (const polite of [0,30]) for (const corrections of [0,20]) {
      const sample = {...s, longest:5, average:32, polite, corrections, ...variant};
      const {trait,type} = persona(sample);
      personaNames.add(trait + type);
    }
  }
  assert.equal(personaNames.size,32);
  for (let i = 0; i < 10; i++) {
    const sample = {...s, days:20+i, prompts:100+i*5, longest:3+i, night:i*10, polite:i*3, corrections:i*4};
    const tones = ['literary','playful','factual'].map(tone => letter(sample,defaults,{tone}));
    assert.equal(new Set(tones).size,3);
    for (const line of tones) {
      assert.doesNotMatch(line,/赋能|沉淀|星辰大海|双向奔赴|一路生花/);
      assert.ok(line.length >= 120 && line.length <= 160);
      assert.ok(line.includes(String(sample.days)) && line.includes(String(sample.prompts)));
    }
    letters.add(tones[0]);
  }
  assert.equal(letters.size,10);
  const stats = summarize(demo(2026),2026,zone);
  const p = {...defaults,hideTopics:true,hideExactDates:true,hideLateNightTime:true,hideCatchphrases:true};
  assert.doesNotMatch(material(stats,p,{}),/代码调试|请帮我|02:40|10 月 8 日/);
  for (const closing of ['sk-test-demo','代码调试','请帮我','一路生花','02:40','1月8日']) {
    assert.throws(()=>compose(stats,{...p,closing},false,[]),{code:'privacy_blocked'});
    assert.equal(safeEnhancement({letter: '24 天，120 个问题。' + closing}, stats,p,[]), undefined);
  }
  const edited = compose(stats,{...p,closing:'来年，继续找好问题。'},false,[]);
  assert.match(edited.cards[6].markup,/来年，继续找好问题/);
});

test('editions remove credit, QR only on P8, never put report content in the destination', () => {
  const s = summarize(demo(2026),2026,zone);
  const get = options => compose(s,defaults,false,[],true,options).cards;
  const clean = get({platform:'clean'}), xhs = get({platform:'xhs'});
  assert.ok(clean.every(c=>!c.markup.includes('AI WRAPPED') && !c.markup.includes('class="qr"')));
  assert.ok(xhs.every(c=>!c.markup.includes('class="qr"')));
  const chat = get({platform:'wechat',landing:'https://wrapped.example/zh/'});
  assert.deepEqual(chat.filter(c => c.markup.includes('class="qr"')).map(c=>c.id), ['P8']);
  assert.deepEqual(chat.slice(0,7),clean.slice(0,7));
  for (const landing of ['https://wrapped.example/?id=secret','http://wrapped.example/',undefined]) {
    assert.throws(()=>get({platform:'wechat',landing}),{code:'invalid_arguments'});
  }
});

test('mixed scan isolates a bad format and a missing path without falling back to private sources', async t => {
  const root = await temporary(t);
  const dir = join(root, 'brain', 'one', '.system_generated', 'logs');
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir, 'transcript.jsonl'), JSON.stringify({type:'USER_INPUT', content:'写作',timestamp:date(1)}));
  await writeFile(join(root,'log.jsonl'),JSON.stringify(user('id','写作',date(2))));
  await writeFile(join(root,'session.jsonl'),[
    {sessionId:'id',projectHash:'p',startTime:date(3)}, {id:'u',type:'user',content:'写作',timestamp:date(3)},
  ].map(x=>JSON.stringify(x)).join('\n'));
  await writeFile(join(root,'export.json'),'[2]');
  const result = summarize(await scan([root,join(root,'missing')]),2026,'UTC');
  assert.deepEqual(new Set(result.sourceNames),new Set(['Claude Code','Gemini CLI','Antigravity']));
  assert.equal(result.prompts,3);
  assert.ok(result.failures.length);
  const roots = localRoots(localSources,{CODEX_HOME:join(root,'codex'),GEMINI_CLI_HOME:join(root,'gemini')}, root);
  for (const sub of ['codex/sessions','codex/archived_sessions','gemini/tmp','.gemini/antigravity/brain']) {
    assert.ok(roots.some(r=>r.path===join(root,sub)));
  }
});

test('hidden greetings match case and width variants, time filtering permits actual month totals', () => {
  const stats = sample(60,15,2026,'Please translate');
  const p = { ...defaults, hideCatchphrases:true, hideLateNightTime:true };
  for (const closing of ['Please 继续', 'ＰＬＥＡＳＥ', '凌晨两点半', '三点四十七']) {
    assert.throws(()=>compose(stats,{...p,closing},false,[]),{code:'privacy_blocked'});
    assert.equal(safeEnhancement({letter: '15 天，60 次提问。',caption:closing},stats,p,[]),undefined);
  }
  assert.ok(safeEnhancement({letter:'15 天，60 次提问。',trend:'10 月 60 次'},stats,p,[]));
});

test('different Claude models unlock P5 without telemetry, catalog aliases and private names stay off cards', () => {
  const data = collect(Array.from({length:15}, (_,i) => user('u'+i,'日常',date(i+1))));
  const add = model => {
    const row = assistant(model, '回复', null);
    row.message.model = model;
    data.messages.push(...collect([row]).messages);
    return summarize(data,2026,zone);
  };
  add('claude-sonnet-4');
  assert.equal(add('claude-sonnet-4-20250514').modelCount,1);
  const s = add('claude-opus-4');
  assert.equal(s.modelCount,2);
  assert.ok(pages(s,false).includes('P5'));
  const partner = compose(add('claude-private-name'),defaults,false,[]).cards.find(c=>c.id==='P5');
  assert.match(plain(partner.markup),/3 种模型.*claude-sonnet-4.*claude-opus-4/);
  assert.doesNotMatch(plain(partner.markup),/private|Token/);
});

test('explicit coverage needs one unambiguous healthy source, private dictionary is isolated per scan', async t => {
  const {applyCoverage, withDictionary} = await import('../dist/settings.js');
  const dir = await temporary(t), path = join(dir, 'coverage.json'), dict = join(dir, 'terms.json');
  const rows = [user('u','MY_PRIVATE_POLITE'),assistant('one','好')];
  await writeFile(join(dir,'log.jsonl'), rows.map(r=>JSON.stringify(r)).join('\n'));
  await writeFile(path, JSON.stringify({'claude-code': coverage([1,366])}));
  await writeFile(dict, JSON.stringify({polite:['my_private_polite']}));
  const read = () => scan([dir],localSources,[dict,path]);
  const [data, unaffected] = await Promise.all([withDictionary(dict,read),read()]);
  assert.equal(summarize(data,2026,'UTC').polite,1);
  assert.equal(summarize(unaffected,2026,'UTC').polite,0);
  assert.doesNotMatch(JSON.stringify(data),/private_polite/i);
  await applyCoverage(data,path);
  assert.equal(data.manifests[0].coverage_completeness,'verified_complete');
  unaffected.manifests[0].coverage_completeness='known_gaps';
  await applyCoverage(unaffected,path);
  assert.equal(unaffected.manifests[0].coverage_completeness,'known_gaps');
  data.manifests.push({...data.manifests[0]});
  await assert.rejects(applyCoverage(data,path),{code:'invalid_arguments'});
  await writeFile(path, JSON.stringify({'claude-code': coverage([30,1])}));
  await assert.rejects(applyCoverage(unaffected,path),{code:'invalid_arguments'});
});
