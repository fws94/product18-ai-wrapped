"""POSIX integration check. Only synthetic Claude Code logs and a disposable home."""
import errno
import json
import os
from pathlib import Path
import pty
import re
import selectors
import shutil
import signal
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which('node')
assert NODE


def invoke(command, env, split):
    # pty.fork gives the invoking process a real controlling terminal. With split
    # enabled we separately collect stdout, stderr and direct terminal writes.
    streams = [os.pipe(), os.pipe()] if split else []
    child, master = pty.fork()
    if not child:
        for target, (read, write) in enumerate(streams, start=1):
            os.close(read)
            os.dup2(write, target)
            os.close(write)
        os.chdir(ROOT)
        os.execve(NODE, [NODE, *command], env)
    output = {'pty': b'', 'stdout': b'', 'stderr': b''}
    deadline = time.monotonic() + 75
    with selectors.DefaultSelector() as selector:
        selector.register(master, selectors.EVENT_READ, 'pty')
        for name, (read, write) in zip(('stdout', 'stderr'), streams):
            os.close(write)
            selector.register(read, selectors.EVENT_READ, name)
        try:
            while selector.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError(command[0])
                for event, _ in selector.select(remaining):
                    try:
                        payload = os.read(event.fd, 65536)
                    except OSError as exc:
                        if exc.errno != errno.EIO:
                            raise
                        payload = b''
                    if not payload:
                        selector.unregister(event.fd)
                        os.close(event.fd)
                    else:
                        output[event.data] += payload
        except BaseException:
            os.kill(child, signal.SIGTERM)
            raise
        finally:
            for fd in list(selector.get_map()):
                os.close(fd)
            _, status = os.waitpid(child, 0)
    return os.waitstatus_to_exitcode(status), output


def exercise(folder, action, expected, code, split):
    home = folder / 'synthetic-user'
    home.mkdir()
    state = home / 'private-state'
    audit = home / 'events'
    logs = home / 'sample.jsonl'
    dest = home / 'SYNTHETIC_PRIVATE_PREVIEW'
    rows = [
        {'type': 'user', 'sessionId': 'sample', 'uuid': f'message-{n}',
         'message': {'role': 'user', 'content': 'SYNTHETIC_PRIVATE_PREVIEW sk-test-dummy123 /Users/synthetic-user/data'},
         'timestamp': f'2026-08-{1 + n % 6:02}T01:02:03Z'} for n in range(36)
    ]
    logs.write_text('{"bad":' if action == 'broken' else '\n'.join(map(json.dumps, rows)))
    env = dict(os.environ, XDG_STATE_HOME=str(state), HOME=str(home), TEST_ACTION=action,
               TEST_AUDIT=str(audit), CLAUDE_CONFIG_DIR=str(home), LANG='en_US.UTF-8')
    if 'PLAYWRIGHT_BROWSERS_PATH' not in env:
        cache = Path.home() / ('Library/Caches' if os.uname().sysname == 'Darwin' else '.cache')
        env['PLAYWRIGHT_BROWSERS_PATH'] = str(cache / 'ms-playwright')
    entry = 'bin/ai-wrapped.mjs' if action == 'broken' else 'test/host-driver.mjs'
    status, outputs = invoke([entry, 'generate', '--caller', 'host-agent', '--input', str(logs),
                              '--output', str(dest), '--year', '2026'], env, split)
    trace = audit.read_text().splitlines() if audit.exists() else []
    payload = outputs.pop('stdout' if split else 'pty')
    assert not any(outputs.values()), outputs
    assert payload.count(b'\n') == 1, payload
    result = json.loads(payload)
    assert re.fullmatch('[0-9a-f]{32}', result.pop('run_id'))
    assert result == ({'status': expected, 'error_code': code} if code else {'status': expected}), (result, trace)
    assert status == int(bool(code)), status
    assert not list((state / 'ai-wrapped' / 'runs').iterdir())
    assert all(line in ('mode 700', 'preview', 'done') for line in trace), trace
    if action != 'broken':
        assert 'mode 700' in trace, trace
    if action in ('ok', 'cancel', 'close'):
        assert 'preview' in trace, trace
    if action == 'ok':
        assert len(list(dest.glob('*.png'))) == 4 and len(list(dest.glob('*.txt'))) == 2
        assert all('SYNTHETIC_PRIVATE_PREVIEW' not in f.read_text() for f in dest.glob('*.txt'))
    else:
        assert not dest.exists()
    print(action, 'separate streams' if split else 'terminal', result, 'OK', flush=True)


def debug_environment(folder, split):
    # Never enable child diagnostics with the real test runner's environment.
    path = folder / 'SYNTHETIC_PRIVATE_PREVIEW.jsonl'
    path.write_text('{"broken":')
    env = {'HOME': str(folder), 'XDG_STATE_HOME': str(folder / 'state'),
           'NODE_DEBUG': 'child_process', 'TEST_MARKER': 'SYNTHETIC_PRIVATE_PREVIEW'}
    for cmd in [['skills/ai-wrapped/run.mjs'], ['bin/ai-wrapped.mjs', '--caller=host-agent']]:
        status, outputs = invoke([*cmd, 'generate', '--input', str(path)], env, split)
        payload = outputs.pop('stdout' if split else 'pty')
        assert not any(outputs.values()), {k: len(v) for k, v in outputs.items()}
        assert payload.count(b'\n') == 1 and b'SYNTHETIC_PRIVATE_PREVIEW' not in payload
        result = json.loads(payload)
        assert re.fullmatch('[0-9a-f]{32}', result.pop('run_id'))
        assert result == {'status': 'error', 'error_code': 'diagnostics_enabled'} and status == 1
        assert not (folder / 'state').exists()
        print('debug', cmd[0], 'separate streams' if split else 'terminal', 'OK', flush=True)


if __name__ == '__main__':
    for separate in [True, False]:
        with tempfile.TemporaryDirectory(prefix='aw-debug-') as tmp:
            debug_environment(Path(tmp), separate)
        for scenario, status, code in [('ok', 'ok', None), ('broken', 'error', 'parse_failed'),
                                       ('cancel', 'cancelled', None), ('unavailable', 'error', 'local_ui_unavailable'),
                                       ('close', 'cancelled', None)]:
            with tempfile.TemporaryDirectory(prefix='aw-') as tmp:
                exercise(Path(tmp), scenario, status, code, separate)
