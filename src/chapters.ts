import QRCode from 'qrcode';
import { html } from './html.js';
import { letter, type Edition } from './letter.js';
import { WrappedError, type Privacy } from './model.js';
import { lint } from './privacy.js';
import type { Stats } from './stats.js';

function heat(s: Stats, p: Privacy) {
  if (s.humanSpan < 183 || p.hideExactDates) {
    const top = Math.max(...s.timeline.map(m => m.n));
    return html`<div class="month-bars">${s.timeline.map(m =>
      html`<div><b>${m.n}</b><i style="height:${4 + m.n / top * 50}px"></i>${m.month}月</div>`)}
      </div>`;
  }
  const jan = Date.UTC(s.year, 0, 1);
  const days = (Date.UTC(s.year + 1, 0, 1) - jan) / 86400000;
  return html`<svg class="annual" viewBox="0 0 470 62" aria-label="按天排列的提问次数">
    ${Array.from({ length: days }, (_, i) => {
      const date = new Date(jan + i * 86400000).toISOString().slice(0, 10);
      const n = s.daily[date] ?? 0;
      return html`<rect x="${Math.floor(i / 7) * 8.9}" y="${(i % 7) * 9}" width="7" height="7" rx="1"
        fill="currentColor" opacity="${n ? 0.3 + 0.7 * Math.sqrt(n / s.peakCount) : 0.09}"/>`;
    })}</svg>`;
}

export function rhythm(s: Stats, p: Privacy) {
  const max = Math.max(...s.hours);
  const y = (n: number) => 98 - 84 * n / max;
  const curve = s.hours.map((n, i) => i ?
    `C${20*i-10} ${y(s.hours[i-1])},${20*i-10} ${y(n)},${i*20} ${y(n)}` : `M0 ${y(n)}`).join(' ');
  const night = Boolean(s.night);
  const when = p.hideExactDates || !s.latestDate ? '' :
    `${Number(s.latestDate.slice(5, 7))} 月 ${Number(s.latestDate.slice(8))} 日 `;
  return html`<h2>${night ? '深夜，光标还亮着' : '日常，也有节奏'}</h2>
    <svg class="moon" viewBox="-85 -65 170 130" aria-hidden="true">
      <circle r="47" fill="#ffdb86"/>
      <g fill="none" stroke="#ffe09b" transform="rotate(-22)">
        <ellipse rx="80" ry="14"/><ellipse rx="74" ry="10" opacity=".65"/>
      </g>
    </svg>
    <div class="streak"><b>${s.streak}</b> 天 <span>最长连续提问</span></div>
    <div class="axis"><span>有记录的日子 · ${s.days} 天</span>
      <span>${s.humanSpan >= 183 && !p.hideExactDates ? '每格一天，越亮提问越多' : '各月提问数'}</span></div>
    ${heat(s, p)}
    <div class="axis"><span>一天里的提问分布</span><span>高峰在 ${s.peakHour} 时 · ${max} 次</span></div>
    <svg class="pulse" viewBox="-4 0 468 108">
      ${[14, 56, 98].map(y => html`<path d="M0 ${y}H460" stroke="currentColor" opacity=".22" stroke-dasharray="3 4"/>`)}
      <path d="${curve} L460 98 H0Z" fill="currentColor" opacity=".12"/>
      <path d="${curve}" fill="none" stroke="currentColor" stroke-width="2.5"/>
      <circle cx="${s.peakHour*20}" cy="14" r="4" fill="currentColor"/>
    </svg><div class="ticks24"><span>0 时</span><span>6 时</span><span>12 时</span><span>18 时</span><span>23 时</span></div>
    <div class="postmark">${night ? p.hideLateNightTime ? `深夜时段，留下了 ${s.night} 个问题。` :
      `最晚的一次提问，停在 ${when}${s.latest}。` : `在白天和傍晚，写下了 ${s.prompts} 个问题。`}</div>`;
}

export function partners(s: Stats, p: Privacy) {
  const separate = s.sourceCount > 1 && !s.comparison.comparable;
  const share = !separate && s.distribution.length > 1;
  const list = share ? s.distribution : s.tools ? s.toolCounts : !p.hideTopics ? s.topics : [];
  const denominator = list.reduce((sum, [, n]) => sum + n, 0);
  const date = (d: string) => d.slice(5, p.hideExactDates ? 7 : 10).replace('-', '.');
  const ranges = s.sourceStats.slice(0, 5);
  const range = (a: string, b: string) => date(a) === date(b) ?
    date(a) + (p.hideExactDates ? ' 月' : '') : date(a) + '–' + date(b) + (p.hideExactDates ? ' 月' : '');
  const labels = s.modelLabels.slice(0, 2).join(' · ');
  const models = s.modelCount >= 2 && !separate && !share ? `记录到 ${s.modelCount} 种模型${labels ? ' · ' + labels : ''}` : '';
  return html`<h2>我的搭档版图</h2>
    <div class="compass"><strong>${s.sourceNames.length}</strong> 个来源
      <span>${s.tools ? `工具调用 ${s.tools} 次` : `提问 ${s.prompts} 次`}</span></div>
    <div class="map-title">${separate ? '各自统计 · 覆盖期不足以合并比较' :
      share ? `模型调用占比 · ${s.sourceCount > 1 ? '共同覆盖 ' + Math.floor(s.comparison.days) + ' 天' : '单一来源'}` :
      s.tools ? '工具调用次数' : list.length ? '可分类的提问' : '对话记录'}</div>
    <div class="atlas">${separate || !list.length ? ranges.map((entry, i) =>
      html`<div class="source-line"><b>${entry.label}${s.sourceNames.length !== s.sourceCount ? ' ' + (i + 1) : ''}</b>
        <span>${range(entry.start, entry.end)} · ${entry.state}</span>
        <strong>${
          entry.prompts ? entry.prompts + ' 问' : entry.total ? '仅用量' : '无提问'}</strong></div>`) : list.slice(0, 5).map(([key, n]) =>
      html`<div class="bar-line"><b style="font-size:${Math.min(17, 205/key.length)}px">${key}</b><div><i style="width:${100 * n / denominator}%"></i></div>
        <strong>${share ? (100*n/denominator).toFixed(1) + '%' : n + ' 次'}</strong></div>`)}
    </div>
    <div class="map-note" style="font-size:${models ? 14 : 19}px">${models ? models : separate && s.sourceCount > 5 ? '另有 ' + (s.sourceCount - 5) + ' 处来源，详见预览。' :
      s.tools ? `${s.toolTypes} 类工具，最常用来${s.toolCounts[0][0]}。` :
      !p.hideTopics && s.topic ? `聊得最多的场景是「${s.topic}」。` : `这段时间，共有 ${s.sessions} 场对话。`}</div>`;
}

export function timeline(s: Stats, p: Privacy, edition: Edition) {
  const peaks = [...s.timeline].sort((a, b) => b.n - a.n || a.month - b.month);
  const nodes = peaks.slice(0, 4).sort((a, b) => a.month - b.month);
  const series = s.timeline;
  const x = (m: number) => 10 + 444 * (m - series[0].month) / (series.at(-1)!.month - series[0].month);
  const y = (n: number) => 86 - 72 * n / peaks[0].n;
  return html`<h2>问号走过的月份</h2>
    <p class="trend-intro">${series.length} 个月留下提问，${peaks[0].month} 月最密集。</p>
    <svg class="trend" viewBox="0 0 464 108" aria-label="有记录月份的提问数">
      <path d="M10 90 H454" fill="none" stroke="currentColor" opacity=".3"/>
      ${series.map((m, i) => html`
        ${i && m.month === series[i-1].month + 1 ? html`<path d="M${x(series[i-1].month)} ${y(series[i-1].n)} L${x(m.month)} ${y(m.n)}" stroke="currentColor" stroke-width="2"/>` : ''}
        <path d="M${x(m.month)} 90 V${y(m.n)}" stroke="currentColor" stroke-dasharray="2 3"/>
        <circle cx="${x(m.month)}" cy="${y(m.n)}" r="5" fill="currentColor"/>
        <text x="${x(m.month)}" y="106" text-anchor="middle">${m.month}</text>`)}
    </svg>
    <div class="timeline">${nodes.map(m => html`<div><b>${m.month} 月</b><i></i>
      <span>${!p.hideTopics && m.topic ? m.topic : '当月提问'}</span><strong>${m.n} 次</strong></div>`)}</div>
    <p class="trend-note">${!p.hideTopics && edition.enhancement?.trend ||
      `选取提问最多的 ${nodes.length} 个月，按时间排列。`}</p>`;
}

export function postcard(s: Stats, p: Privacy, edition: Edition) {
  const body = letter(s, p, edition);
  return html`<div class="seal">${s.year}<br>年末寄出</div>
    <h2>写给提问的你</h2>
    <div class="letter" style="font-size:${body.length > 155 ? 19 : 20}px">${body}</div>
    <div class="signature">—— 屏幕另一端，陪你敲过字的搭档</div>`;
}

// Encode the public landing page only. No report identifiers, user data,
// redirects, third-party image generation services or remote fonts.
export function qr(landing: string | undefined, terms: string[]) {
  if (!landing || !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/[a-z0-9._~-]*)*$/i.test(landing) || landing.length > 100) {
    throw new WrappedError('invalid_arguments');
  }
  lint(landing.slice(8).replace(/^www\./i, ''), terms, '二维码');
  const modules = QRCode.create(landing, { errorCorrectionLevel: 'M' }).modules;
  let path = '';
  for (let y = 0; y < modules.size; y++) for (let x = 0; x < modules.size; x++) {
    if (modules.get(y, x)) path += `M${x} ${y}h1v1h-1z`;
  }
  return html`<svg class="qr" shape-rendering="crispEdges" viewBox="-4 -4 ${modules.size+8} ${modules.size+8}" aria-label="中文说明页">
    <path fill="currentColor" d="${path}"/></svg>`;
}
