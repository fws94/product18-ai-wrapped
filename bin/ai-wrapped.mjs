#!/usr/bin/env node
import { runHost } from './host.mjs';

const args = process.argv.slice(2);
const host = args.some((arg, i) => arg === '--caller=host-agent' ||
  (arg === '--caller' && args[i + 1] === 'host-agent'));
if (host) {
  await runHost(args);
} else {
  try {
    const { run } = await import('../dist/cli.js');
    const result = await run(args, 'cli');
    if (result.status === 'error') process.exitCode = 1;
    if (result.status === 'cancelled') console.log('已取消，未导出。');
  } catch {
    console.error('本地程序未就绪，请确认已运行 npm ci 和 npm run build。');
    process.exitCode = 1;
  }
}
