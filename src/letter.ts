import type { Enhancement } from './inference.js';
import { WrappedError, type Privacy } from './model.js';
import { lint } from './privacy.js';
import { pages, persona, type Stats } from './stats.js';

export interface Edition {
  platform?: 'xhs' | 'wechat' | 'clean';
  tone?: 'literary' | 'playful' | 'factual';
  landing?: string;
  enhancement?: Enhancement;
}

const tones = { literary: '克制文艺', playful: '朋友调侃', factual: '冷静纪实' };
export function material(s: Stats, p: Privacy, edition: Edition) {
  const trend = pages(s, false).includes('P6') ? s.timeline.map(m =>
    [m.month + '月', m.n + '次', ...(!p.hideTopics && m.topic ? [m.topic] : [])].join(' ')) : [];
  return [
    `${s.year} 年 · ${tones[edition.tone ?? 'literary']}`,
    `活跃天数 ${s.days} 天，提问数 ${s.prompts} 次，最长对话提问数 ${s.longest} 次。`,
    `礼貌表达 ${s.polite} 次，纠错提醒 ${s.corrections} 次。`,
    ...trend,
  ].join('\n');
}

const banned = /赋能|沉淀|星辰大海|双向奔赴|一路生花|全网|排名|击败|超越了/u;
const privateDetail = /\d:\d|\d{1,2}[./-]\d{1,2}|月[一二三四五六七八九十廿零两\d]+[日号]|[一二三四五六七八九十零两\d]+[点时](?:半|一刻|三刻|[一二三四五六七八九十零两\d]+分?)/u;
const folded = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]/gu, '');
function restricted(text: string, s: Stats, p: Privacy) {
  const value = folded(text);
  return banned.test(value) || privateDetail.test(value) ||
    (p.hideTopics && s.topics.some(([topic]) => value.includes(folded(topic)))) ||
    (p.hideCatchphrases && s.phrases.some(([phrase]) => value.includes(folded(phrase))));
}

export function safeEnhancement(candidate: Enhancement | null, s: Stats, p: Privacy, terms: string[]) {
  if (!candidate) return;
  const text = [candidate.letter, candidate.caption ?? '', candidate.trend ?? ''].join('\n');
  if (restricted(text, s, p)) return;
  const anchors = [s.days, s.prompts, s.longest, s.polite, s.corrections];
  const numbers = candidate.letter.match(/\d+/g)?.map(Number) ?? [];
  if (numbers.filter(n => anchors.includes(n)).length < 2) return;
  try { lint(text, terms, '增强文案'); } catch { return; }
  return candidate;
}

export function letter(s: Stats, p: Privacy, edition: Edition) {
  const { tone = 'literary', enhancement } = edition;
  const n = s.prompts, d = s.days;
  const type = persona(s).type;
  const observation = {
    深夜提问者: `有 ${s.night} 个问题写在深夜。屏幕上那一小块亮光，也留在了这本年末的记录里。`,
    追问家: `最长的一页，你在同一场对话里问了 ${s.longest} 次。第一行写完，后面还有那么多行。`,
    实验派: `除了文字，这本记录里还有 ${s.toolTypes} 类工具留下的痕迹，一共记下 ${s.tools} 次调用。`,
    长文作者: `你平均一次写下 ${s.average} 个字。读到问号之前，我常常已经读完了长长的一段话。`,
    冲刺选手: `有一天，你连着写下了 ${s.peakCount} 个问题。翻到这一页时，几乎找不到空白的地方。`,
    长跑选手: `你把这些问号分给了 ${s.timeline.length} 个月。哪怕隔了一段时间，总还有下一次见面的机会。`,
    短句派: `你平均只用 ${s.average} 个字就能问完一个问题。短短一行，读起来也有自己的节奏。`,
    观察家: `最热闹的一天有 ${s.peakCount} 个问号。翻回那些安静的页码，一两个问题也值得停下来看看。`,
  }[type];
  const start = {
    literary: `把这段记录按日子排开，有 ${d} 天亮着灯。你在这里留下 ${n} 个问题，短短长长，成了一封分很多次才写完的信。`,
    playful: `翻了翻聊天记录，你这一年有 ${d} 天来找我，一共递来 ${n} 个问号。要是每个问号都配一张便签，我的桌面早就贴满了。`,
    factual: `回看这段记录，能找到 ${d} 个有提问的日子，共 ${n} 次提问，分布在 ${s.sessions} 场对话里。平均每次，你写下 ${s.average} 个字。`,
  }[tone];
  const detail = tone === 'literary' ? observation :
    s.longest === 1 ? '每一次你都另起一页，把一个问题留在一场单独的对话里。' :
    tone === 'playful' ? `最长那一回，你一口气问了 ${s.longest} 次。看来，聊天框里的回车键也没少加班。` :
    `提问最密集的一天，你发了 ${s.peakCount} 条消息。最长的一场对话，记下了 ${s.longest} 次提问。`;
  const habit = s.night / n >= 0.25 && (tone !== 'literary' || type !== '深夜提问者') ? `在这些问号里，有 ${s.night} 个落在了夜深的时候。` :
    s.polite / n >= 0.25 ? `读到其中 ${s.polite} 句客气的话，我也想认真回个礼。` :
    s.corrections / n >= 0.15 ? `其中有 ${s.corrections} 次，你特意提醒我再核对一下。` :
    `最长的一段，你连续 ${s.streak} 天都来这里写下了问题。`;
  const end = {
    literary: '再见面时，愿你带来一个连自己也好奇的新问题。',
    playful: '明年见。下一张便签，记得给我留个位置。',
    factual: '下一年，我们还可以沿着这些问题，回看提问的方式如何变化。',
  }[tone];
  const draft = start + detail + habit + end;
  const generated = enhancement?.letter ?? (draft.length > 160 ? start + detail + end :
    draft.length < 120 ? start + detail + habit + '谢谢你把这些问号留在这里。' + end : draft);
  if (!p.closing) return generated;
  const closing = p.closing.normalize('NFKC');
  if (restricted(closing, s, p) || /[<>\p{C}\p{Zl}\p{Zp}]/u.test(closing) ||
      [...closing].length > 36 || closing.split(/[。！？!?]/u).filter(Boolean).length > 2) {
    throw new WrappedError('privacy_blocked', '回信结尾');
  }
  const body = enhancement ? generated.replace(/[^。！？]*[。！？]?$/u, '').slice(0, 124) : start + detail + habit;
  const last = Math.max(body.lastIndexOf('。'), body.lastIndexOf('！'), body.lastIndexOf('？'));
  return (last > 70 ? body.slice(0, last + 1) : start + detail + habit) + p.closing;
}
