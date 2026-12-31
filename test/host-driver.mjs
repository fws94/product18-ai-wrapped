// Exercise the production IPC/PTY boundary with an automated, isolated UI driver.
// No test switch, alternate worker path or unattended confirmation exists in the CLI.
import { runHost } from '../bin/host.mjs';
await runHost(process.argv.slice(2), new URL('./ui-worker.mjs', import.meta.url));
