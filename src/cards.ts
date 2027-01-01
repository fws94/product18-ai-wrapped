import { partners, postcard, qr, rhythm, timeline } from './chapters.js';
import type { Edition } from './letter.js';
import { html, plain } from './html.js';
import { WrappedError, type Privacy } from './model.js';
import { lint } from './privacy.js';
import { pages, persona, type Stats, type PageId } from './stats.js';

const fmt = (n: number) => n.toLocaleString('en-US');
const percent = (n: number) => `${(n * 100).toFixed(1)}%`;
const short = (n: number) => n < 1_000_000 ? fmt(n) :
  n < 1e8 ? (n / 1e4).toFixed(2) + '万' : n < 1e12 ? (n / 1e8).toFixed(2) + '亿' :
  (n / 1e12).toFixed(2) + '万亿';
function range(s: Stats, p: Privacy) {
  const show = (d: string) => d.slice(0, p.hideExactDates ? 7 : 10).replaceAll('-', '.');
  return show(s.start) === show(s.end) ? show(s.start) : `${show(s.start)} – ${show(s.end)}`;
}

function sparkle(size = 26) {
  return html`<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 32 32" fill="currentColor">
    <path d="M16 0C17.6 12.6 19.4 14.4 32 16C19.4 17.6 17.6 19.4 16 32C14.4 19.4 12.6 17.6 0 16C12.6 14.4 14.4 12.6 16 0Z"/></svg>`;
}

function orbit() {
  return html`<svg class="orbit" viewBox="0 0 540 406" aria-hidden="true">
    <circle cx="270" cy="202" r="174" fill="#d73527"/>
    <g fill="none" stroke="currentColor" stroke-width="1.25" transform="rotate(-23 270 202)">
      <ellipse cx="270" cy="202" rx="270" ry="69"/>
      <ellipse cx="270" cy="202" rx="266" ry="55" stroke-width=".55"/>
      <circle cx="14" cy="222" r="7" fill="currentColor"/>
      <circle cx="506" cy="169" r="3" fill="currentColor"/>
    </g>
    <g fill="currentColor">
      <path d="M88 55Q91 77 113 80Q91 83 88 105Q85 83 63 80Q85 77 88 55Z"/>
      <path d="M451 288Q455 317 484 321Q455 325 451 354Q447 325 418 321Q447 317 451 288Z"/>
      <path d="M482 277Q483 288 494 289Q483 290 482 301Q481 290 470 289Q481 288 482 277Z"/>
    </g></svg>`;
}

function cover(s: Stats, word: string, mini: boolean) {
  const count = fmt(s.prompts);
  const size = Math.min(23, 455 / (13 + count.length));
  return html`<div class="mast">${s.year}，我和 AI 的${mini ? '片刻' : '这一年'}</div>
    <div class="planet">${orbit()}
      <div class="word">${word}</div>
      <div class="orbit-label">${mini ? '一份轻记录' : '年度关键词'}</div>
    </div>
    <div class="lead" style="font-size:${size}px"><b>${s.days}</b> 个活跃日，<b>${count}</b> 次提问。</div>
    <div class="sublead">${mini ? '留住这几次相遇，等下一个问题。' :
      `记录跨越 ${s.span} 天，共留下 ${short(s.written + s.received)} 个字。`}</div>`;
}

function waves() {
  return html`<svg class="waves" viewBox="0 -35 540 245" preserveAspectRatio="none" fill="none" aria-hidden="true">
    ${Array.from({ length: 44 }, (_, i) =>
      html`<path d="M-35 ${92 + i * 1.7} C105 ${-98 + i * 5}, 137 ${248 - i * 4}, 278 ${103 + i}
        S421 ${-57 + i * 3.1}, 576 ${51 + i * 3.5}" stroke="currentColor" stroke-width=".8" opacity="${0.35 + i / 80}"/>`)}
  </svg>`;
}

function ledger(s: Stats, p: Privacy) {
  const exact = s.total > 0;
  const combined = s.written + s.received;
  const large = exact ? s.total : combined;
  const hero = large > 999999999 ? short(large) : fmt(large);
  const ratio = s.ratio == null ? '暂无' : `1 ∶ ${s.ratio < 0.1 ? '<0.1' : s.ratio.toFixed(1)}`;
  const values = exact ? [
    ['缓存读取占输入', s.cacheHit == null ? '暂无' : percent(s.cacheHit)],
    ['记录到的模型调用', short(s.calls) + ' 次'],
    ['双方可见文字', short(combined) + ' 字'], ['提问与回复字数比', ratio],
  ] : [
    ['我的提问', short(s.prompts) + ' 次'], ['有对话的日子', fmt(s.days) + ' 天'],
    ['单次对话最多提问', short(s.longest) + ' 次'], ['提问与回复字数比', ratio],
  ];
  const amount = s.cost == null ? '' : s.cost < 0.01 ? '低于 $0.01' : '约 $' + s.cost.toFixed(2);
  const quote = amount ? `公开 API 参考价${amount} · ${s.priceDate.slice(0, 7)} 价目表 · 定价覆盖 ${percent(s.coverage)}` : '';
  return html`<h2>${exact ? '算力账单' : '文字账单'}</h2>
    <div class="amount" style="font-size:${Math.min(101, 714 / hero.length)}px">${hero}</div>
    <div class="amount-unit">${exact ? 'Token · 日志记录的总吞吐量' : '字 · 双方写下的可见文字'}</div>
    ${waves()}
    ${p.supplement ? html`<span class="supplement">常用 · ${p.supplement}（个人自述，未计入统计）</span>` : ''}
    <div class="ledger-grid">${values.map(([label, value]) =>
      html`<div><small>${label}</small><b style="font-size:${Math.min(32, 301 / value.length)}px">${value}</b></div>`)}
    </div>
    <div class="explain">${exact ? s.unattributed ?
      `未拆分 ${short(s.unattributed)} Token · 仅统计有遥测的用量` :
      `输入含缓存 ${short(s.input + s.read + s.write)} · 输出 ${short(s.output)}` :
      `你写了 ${short(s.written)} 字 · ${s.received ? 'AI 回复 ' + short(s.received) + ' 字' : '未读到可见回复'}`}</div>
    ${quote ? html`<div class="quote">${quote}</div>` : ''}`;
}

function temper(s: Stats, p: Privacy) {
  const gauge = (label: string, count: number) => html`<div class="gauge">
    <div class="gauge-name">${label}<strong>${short(count)} 次</strong></div>
    <b>${percent(count / s.prompts)}</b>
    <div class="meter"><i style="width:${100 * count / s.prompts}%"></i></div></div>`;
  const tips = !p.hideCatchphrases && s.phrases.length > 0;
  const notes = tips ? s.phrases.map(([word, n]) => [word, `${n} 次`]) :
    [[`${s.average} 字`, '每次平均'], [`${s.peakCount} 次`, '单日最多'], [`${s.days} 天`, '有过提问']];
  return html`<h2>我和 AI 的脾气</h2>
    <div class="gauges">${gauge('礼貌表达', s.polite)}${gauge('纠错提醒', s.corrections)}</div>
    <div class="gauge-hint">按 ${fmt(s.prompts)} 次提问中的用词统计，每项每条最多计一次。</div>
    <div class="standoff"><div><small>最长一场拉锯战</small><br>
      <b style="font-size:${Math.min(48, 226 / short(s.longest).length)}px">${short(s.longest)}</b> 次提问</div>
      <div class="ticks">${Array.from({ length: 22 }, (_, i) =>
        html`<i style="height:${i % 5 ? 34 : 44}px" class="${i < Math.round(22 * s.longest / s.prompts) ? 'lit' : ''}"></i>`)}
        <span>占所有提问的 ${percent(s.longest / s.prompts)}</span></div>
    </div>
    <div class="note-title">${tips ? '最常用的开场白' : '我的提问习惯'}${sparkle(19)}</div>
    <div class="notes">${notes.map(([word, caption]) =>
      html`<div class="note"><b>${word}</b><small>${caption}</small></div>`)}</div>`;
}

function radar(axes: [string, number][]) {
  const coords = (i: number, r: number) => {
    const a = (i / axes.length) * 2 * Math.PI;
    return [180 + Math.sin(a) * r, 135 - Math.cos(a) * r].map(v => Number(v.toFixed(2)));
  };
  const shape = (r?: number) => axes.map(([, score], i) => coords(i, r ?? score * 98).join(',')).join(' ');
  return html`<svg class="radar" viewBox="0 0 360 277" role="img" aria-label="个人对话习惯">
    <g fill="none" stroke="currentColor" stroke-width="1">
      ${[0.25, 0.5, 0.75, 1].map(r => html`<polygon opacity="0.45" points="${shape(98 * r)}"/>`)}
      ${axes.map((_, i) => html`<path d="M180 135 L${coords(i, 98).join(' ')}" opacity=".45"/>`)}
    </g>
    <polygon points="${shape()}" fill="currentColor" fill-opacity=".36" stroke="currentColor" stroke-width="2"/>
    ${axes.map(([name, score], i) => {
      const [x, y] = coords(i, 121);
      const [cx, cy] = coords(i, score * 98);
      return html`<circle cx="${cx}" cy="${cy}" r="4.5" fill="currentColor"/>
        <text x="${x}" y="${y + 5}" dx="${x > 205 ? 14 : x < 155 ? -14 : 0}" fill="currentColor" text-anchor="middle">${name}</text>`;
    })}
  </svg>`;
}

function back(s: Stats, edition: Edition, terms: string[]) {
  const who = persona(s);
  return html`<div class="identity">${who.trait}<b>${who.type}</b></div>
    <div class="verdict">${who.verdict}</div>
    <div class="map">${sparkle(28)}${radar(who.axes)}${sparkle(48)}</div>
    <div class="fortune"><strong>${s.year + 1} <span>上上签</span></strong>
      <div>${who.wish}</div>${edition.platform === 'wechat' ? qr(edition.landing, terms) : ''}</div>`;
}

function copy(s: Stats, p: Privacy, word: string, mini: boolean, demo: boolean, edition: Edition) {
  const intro = `${s.days} 天，${fmt(s.prompts)} 次提问。`;
  const peak = p.hideExactDates ? '最忙的那天' : `${Number(s.peakDay.slice(5, 7))} 月 ${Number(s.peakDay.slice(8))} 日`;
  const night = !s.night ? '' : p.hideLateNightTime ? `整段记录里，深夜提问共 ${s.night} 次。` :
    `深夜的对话里，最晚的一条提问出现在 ${s.latest}。`;
  const line = mini ? '几次简短的碰面，也值得留个纪念。' : persona(s).verdict;
  const topic = !p.hideTopics && s.topic ? `常聊的话题里，有一项是「${s.topic}」。` : '';
  const phrase = !p.hideCatchphrases && s.phrases.length && s.prompts >= 30 ?
    `我用了 ${s.phrases[0][1]} 次「${s.phrases[0][0]}」开头。` : '';
  const xhs = [
    `01  我的 ${s.year}，藏在 ${fmt(s.prompts)} 次提问里`,
    `02  我和 AI 的 ${s.days} 天`, `03  写给自己的年度关键词，叫「${word}」`,
    '', `翻过这份记录，我给 ${s.year} 选了一个词，叫「${word}」。`,
    `${peak}，我向 AI 提了 ${s.peakCount} 个问题。`, ...[night].filter(Boolean), line,
    ...[topic, phrase, edition.enhancement?.caption].filter(Boolean), '', '你最常用哪句话和 AI 打招呼？', '',
    `#AI年终报告 #${s.year}年度总结 #AI工具`,
    demo ? `Claude Code 合成样例（${range(s, p)}），未读取个人日志。` :
      `仅统计本机可读的 ${s.sourceNames.join("、")} 记录（${range(s, p)}）。`,
  ].join('\n');
  const wechat = [`${demo ? '【合成样例】' : ''}${s.year}，我和 AI 的关键词是「${word}」。`,
    intro, `${s.year + 1}，愿我们一直有问题可问。`].join('\n');
  return { xhs, wechat };
}

export interface Report {
  cards: { id: PageId; markup: string }[];
  xhs: string;
  wechat: string;
  word: string;
}

export function compose(s: Stats, p: Privacy, allowMini: boolean, terms: string[], demo = false, edition: Edition = {}): Report {
  const ids = pages(s, allowMini);
  if ((p.supplement && !['DeepSeek', 'Kimi', '豆包'].includes(p.supplement)) || !ids.length || (p.keyword && !/^\p{Script=Han}{1,2}$/u.test(p.keyword))) throw new WrappedError('invalid_arguments');
  const mini = ids[0] === 'mini';
  const word = p.keyword || (mini ? '初见' : persona(s).keyword);
  const copyText = copy(s, p, word, mini, demo, edition);
  const labels = { P1: '年度封面', P2: '互动记录', P3: s.night ? '深夜陪伴' : '日常陪伴', P4: '对话观察',
    P5: '搭档版图', P6: '时间演变', P7: '年度回信', P8: '年度人格', mini: '轻记录' };
  const source = s.sourceNames.join(' / ');
  const shortSource = source.length > 27 ? `${s.sourceNames.length} 个来源` : source;
  const build = {
    P1: () => cover(s, word, false), mini: () => cover(s, word, true), P2: () => ledger(s, p),
    P3: () => rhythm(s, p), P4: () => temper(s, p), P5: () => partners(s, p),
    P6: () => timeline(s, p, edition), P7: () => postcard(s, p, edition),
    P8: () => back(s, edition, terms),
  };
  const cards = ids.map((id, index) => {
    const title = id === 'P8' ? `YOUR ${s.year} AI PERSONA` : edition.platform === 'clean' ||
      edition.platform === 'wechat' ? `年度记录 · ${s.year}` : `AI WRAPPED · ${s.year}`;
    const markup = html`<article class="card ${id}" aria-label="${labels[id]}">
      <header><span>${title}</span>
        <span>${labels[id]} <i></i> 0${index + 1} / 0${ids.length}</span></header>
      ${build[id]()}
      <footer><span>${demo ? '合成样例' : '本机可读'} · ${shortSource}</span>
        <span>${range(s, p)}</span></footer></article>`.value;
    lint(plain(markup), terms, labels[id]);
    return { id, markup };
  });
  lint(copyText.xhs, terms, '小红书配文');
  lint(copyText.wechat, terms, '朋友圈配文');
  return { cards, word, ...copyText };
}
