#!/usr/bin/env node
import { startPasteDaemon } from './src/daemon.js';

process.umask(0o077);
try {
  if (process.argv.length !== 3) throw new Error('Usage: node daemon-cli.js <socketPath>');
  const daemon = await startPasteDaemon({ socketPath: process.argv[2], token: process.env.PI_PASTE_TOKEN });
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 1000);
    try { await daemon.close(); clearTimeout(deadline); process.exitCode = 0; }
    catch { process.exit(1); }
  }
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  process.stdout.write('Paste daemon ready\n');
} catch {
  // Do not print startup exceptions, paths or environment-derived credentials.
  process.stderr.write('Paste daemon failed to start. Check the private socket directory, exclusive socket path, and PI_PASTE_TOKEN.\n');
  process.exitCode = 1;
}
