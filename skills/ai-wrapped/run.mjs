import { runHost } from '../../bin/host.mjs';

// This entry point cannot switch back to a terminal preview.
await runHost(['--caller', 'host-agent', ...process.argv.slice(2)]);
