import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoLines } from '../dist/demo.js';
import { scan } from '../dist/sources.js';
import { summarize } from '../dist/stats.js';

const home = await mkdtemp(join(tmpdir(), 'wrapped-comparison-'));
try {
  const root = join(home, 'projects', 'synthetic');
  await mkdir(root, { recursive: true });
  const rows = Array.from(demoLines(2026));
  const fixture = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  await writeFile(join(root, 'session.jsonl'), fixture);
  const zone = 'Asia/Shanghai';
  const bin = fileURLToPath(new URL('../node_modules/ccusage/src/cli.js', import.meta.url));
  const run = async label => {
    const report = JSON.parse(execFileSync(process.execPath, [bin, 'claude', 'daily',
      '--offline', '--json', '--timezone', zone, '--no-color'], {
      cwd: home, encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home,
        CLAUDE_CONFIG_DIR: home, ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }) },
    }));
    const data = await scan([join(home, 'projects')]);
    const s = summarize(data, 2026, zone);
    assert.equal(s.calls, 120);
    assert.equal(s.tools, 30);
    assert.equal(s.total, 683020);
    const fields = { inputTokens: s.input, outputTokens: s.output, cacheReadTokens: s.read,
      cacheCreationTokens: s.write, totalTokens: s.total };
    for (const [key, value] of Object.entries(fields)) {
      const other = report.totals[key];
      assert.ok(other > 0 && Math.abs(value - other) / other < 0.005, key);
    }
    console.log(label, fields, 'ccusage', report.totals.totalTokens);
  };
  await run('single file');
  await writeFile(join(root, 'copy.jsonl'), fixture);
  await run('duplicate + repeated tool blocks');
} finally {
  await rm(home, { recursive: true, force: true });
}
