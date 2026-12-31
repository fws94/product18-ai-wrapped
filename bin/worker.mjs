if (process.send) {
  const [runId, ...args] = process.argv.slice(2);
  const { run } = await import('../dist/cli.js').catch(() => ({}));
  const result = run ? await run(args, 'host-agent', runId) : { status: 'error', error_code: 'setup_required' };
  if (process.connected) process.send(result);
}
