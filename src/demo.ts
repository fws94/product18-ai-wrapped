import { ClaudeCollector, digest, manifest } from './claude.js';

// Deterministic synthetic telemetry only. Kept in memory in demo mode.
export function* demoLines(year: number) {
  const prompts = [
    '请帮我看看这段代码为什么报错', '用大白话讲讲这个原理', '不对，换个角度再试',
    '帮我改得更简洁，保留第一段', '请帮我补一组测试', '继续，看看还有哪些情况',
    '为什么这里要用缓存', '再试一次，去掉多余的步骤', '谢谢，把刚才的结果整理成文档',
    '用大白话讲讲这个算法', '请帮我分析一下测试失败的原因', '帮我改得更简洁',
  ];
  let n = 0;
  for (let d = 0; d < 24; d++) {
    const sessionId = `synthetic-${year}-${Math.floor(d / 2)}`;
    const day = new Date(Date.UTC(year, 9, 2 + d * 3, 1 + ((d * 7) % 18), 12));
    const turns = 2 + (d * 3) % 7;
    for (let i = 0; i < turns; i++) {
      const at = day.getTime() + i * 4 * 60000;
      const user = { sessionId, version: '2.1.0', type: 'user', uuid: `user-${n}`,
        timestamp: new Date(at).toISOString(), message: { role: 'user', content: prompts[n % prompts.length] } };
      yield user;
      const usage = {
        input_tokens: 1019 + n * 5, output_tokens: 290 + n % 50,
        cache_read_input_tokens: 2400 + n * 17, cache_creation_input_tokens: 640 + n % 26,
        cache_creation: { ephemeral_5m_input_tokens: 600 + n % 26, ephemeral_1h_input_tokens: 40 },
      };
      const response = {
        sessionId, version: '2.1.0', type: 'assistant', uuid: `reply-${n}`, requestId: `request-${year}-${n}`,
        parentUuid: user.uuid, timestamp: new Date(at + 30000).toISOString(),
        message: {
          role: 'assistant', model: 'claude-sonnet-4-20250514', id: `msg-${year}-${n}`,
          content: [{ type: 'text', text: '可以先用一条最短的样例复现，再改一个条件对比结果。把这两种情况都记录下来，下次再改就能看出差异。' }],
          usage,
        },
      };
      yield response;
      if (n % 4 === 0) {
        yield { ...response, uuid: `extra-${n}`, message: { ...response.message,
          content: [{ type: 'tool_use', id: `tool-${n}`, name: ['Read', 'Write', 'Bash', 'Read', 'WebSearch',
            'Read', 'Bash', 'Agent', 'Write', 'Read'][n / 4 % 10], input: { file_path: 'sample.ts' } }] } };
      }
      n++;
    }
  }
}

export function demo(year: number) {
  const meta = manifest('synthetic');
  meta.files = 1;
  const collector = new ClaudeCollector(meta);
  let i = 0;
  for (const row of demoLines(year)) collector.ingest(row, digest('demo'), ++i);
  return collector.finish();
}
