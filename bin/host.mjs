import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { debuglog } from 'node:util';

const codes = new Set(['invalid_arguments', 'parse_failed', 'input_unavailable', 'local_ui_unavailable',
  'browser_unavailable', 'privacy_blocked', 'unsafe_output', 'output_exists', 'unsafe_state',
  'render_failed', 'io_error', 'setup_required']);
const statuses = new Set(['ok', 'cancelled', 'insufficient_data', 'low_sample']);

// The parent never imports a parser, preview or browser. No inherited stdin,
// stdout, stderr or controlling terminal in the detached worker. Only fixed IPC
// values can cross back to the caller, even if a dependency writes diagnostics.
export async function runHost(args, worker = new URL('./worker.mjs', import.meta.url)) {
  const run_id = randomBytes(16).toString('hex');
  // Node configures diagnostics at startup. Sanitizing the child's environment
  // cannot prevent this parent from logging fork arguments and environment.
  if (debuglog('child_process').enabled) {
    process.stdout.write(JSON.stringify({ status: 'error', error_code: 'diagnostics_enabled', run_id }) + '\n');
    process.exitCode = 1;
    return;
  }
  let response = { status: 'error', error_code: 'io_error', run_id };
  try {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^(?:NODE_OPTIONS|NODE_DEBUG|DEBUG|PWDEBUG|PW_TEST_.*|PLAYWRIGHT_.*_WS_ENDPOINT)$/i.test(key)) delete env[key];
    }
    const child = fork(worker, [run_id, ...args], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], detached: true, windowsHide: true, execArgv: [], env,
    });
    const stop = () => child.kill('SIGTERM');
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('message', result => {
          if (statuses.has(result?.status)) response = { status: result.status, run_id };
          if (result?.status === 'error' && codes.has(result.error_code)) {
            response = { status: 'error', error_code: result.error_code, run_id };
          }
        });
        child.once('close', resolve);
      });
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  } catch { /* fail closed with the opaque response above */ }
  process.stdout.write(JSON.stringify(response) + '\n');
  if (response.status === 'error') process.exitCode = 1;
}
