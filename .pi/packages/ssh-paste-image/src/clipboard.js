import { spawn } from 'node:child_process';
import { MAX_BYTES, TIMEOUT_MS, IMAGE_EXTENSIONS } from './protocol.js';

export async function readClipboard({ maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS, signal } = {}) {
  if (process.platform !== 'linux') throw new Error('Paste daemon supports Linux clipboard images and text only');
  const wayland = Boolean(process.env.WAYLAND_DISPLAY || process.env.WAYLAND_SOCKET || process.env.XDG_SESSION_TYPE === 'wayland');
  const command = wayland ? 'wl-paste' : 'xclip';
  const deadline = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  const run = (args, limit) => capture(command, args, { maxBytes: limit, signal: deadline });
  const types = (await run(wayland ? ['--list-types'] : ['-selection', 'clipboard', '-t', 'TARGETS', '-o'], 64 * 1024)).toString('utf8').split(/\r?\n/).map(s => s.trim());
  const image = Object.keys(IMAGE_EXTENSIONS).find(mime => types.includes(mime));
  const textType = ['text/plain;charset=utf-8', 'text/plain', 'UTF8_STRING', 'STRING'].find(mime => types.includes(mime));
  const mime = image || textType;
  if (!mime) throw new Error('clipboard has no supported image/text content');
  const data = await run(wayland ? ['--no-newline', '--type', mime] : ['-selection', 'clipboard', '-t', mime, '-o'], maxBytes);
  if (!data.length) throw new Error('clipboard has no supported image/text content');
  if (image) return { kind: 'image', mime, byteLength: data.length, dataBase64: data.toString('base64') };
  const text = data.toString('utf8');
  if (Buffer.byteLength(text) > maxBytes) throw new Error('clipboard text exceeds maxBytes');
  return { kind: 'text', text };
}

function capture(command, args, { maxBytes, signal }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('clipboard read timed out or cancelled')); return; }
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const chunks = [];
    let total = 0, stderrBytes = 0, settled = false;
    function finish(error, value) {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (error) {
        // Kill the process group so a helper cannot keep pipe handles alive.
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        child.stdout.destroy(); child.stderr.destroy();
        reject(error);
      } else resolve(value);
    }
    function abort() { finish(new Error('clipboard read timed out or cancelled')); }
    signal.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) finish(new Error(`clipboard output exceeds maxBytes (${maxBytes})`));
      else if (!settled) chunks.push(chunk);
    });
    child.stderr.on('data', chunk => {
      stderrBytes += chunk.length;
      if (stderrBytes > 8192) finish(new Error('clipboard stderr exceeds 8192 bytes'));
    });
    child.on('error', () => finish(new Error(`${command} unavailable. Install and configure the active clipboard backend.`)));
    child.on('close', code => {
      if (settled) return;
      if (code === 0) finish(undefined, Buffer.concat(chunks, total));
      else finish(new Error(`${command} failed to read clipboard`));
    });
  });
}
