import net from 'node:net';
import path from 'node:path';
import { chmod, lstat } from 'node:fs/promises';
import { privateDirectory } from './private-path.js';
import { encodeJsonLine, errorResponse, okResponse, parseJsonLine, validateRequest, validatePayload, MAX_BYTES, TIMEOUT_MS } from './protocol.js';
import { readClipboard } from './clipboard.js';

export async function startPasteDaemon({ socketPath, token, maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS, host, port } = {}) {
  if (host !== undefined || port !== undefined) throw new Error('Only Unix sockets are supported');
  if (typeof socketPath !== 'string' || !path.isAbsolute(socketPath) || socketPath.includes('\0')) throw new Error('An absolute Unix socketPath is required');
  if (typeof token !== 'string' || !token.trim() || Buffer.byteLength(token) > 4096) throw new Error('PI_PASTE_TOKEN is missing or invalid');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES) throw new Error('Invalid maxBytes');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > TIMEOUT_MS) throw new Error('Invalid timeoutMs');
  await privateDirectory(path.dirname(socketPath));
  // Node can replace a stale socket on some platforms. Refuse every existing entry.
  try { await lstat(socketPath); throw new Error('EADDRINUSE: paste socket path already exists'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const peers = new Set();
  const tasks = new Set();
  let active = false, ready = false, closed;
  const server = net.createServer(socket => {
    socket.on('error', () => {});
    if (!ready || peers.size >= 16) { socket.destroy(); return; }
    peers.add(socket);
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); socket.destroy(); }, timeoutMs);
    socket.on('close', () => { clearTimeout(timer); controller.abort(); peers.delete(socket); if (active === socket) active = false; });
    const task = handle(socket, controller.signal).catch(() => socket.destroy()).finally(() => tasks.delete(task));
    tasks.add(task);
  });
  async function handle(socket, signal) {
    try {
      const request = await readRequestLine(socket);
      validateRequest(request, token);
      signal.throwIfAborted();
      if (request.maxBytes !== undefined && (!Number.isSafeInteger(request.maxBytes) || request.maxBytes < 1)) throw new Error('Invalid requested maxBytes');
      if (active) throw new Error('Paste daemon busy');
      active = socket;
      const payload = await readClipboard({ maxBytes: Math.min(request.maxBytes ?? maxBytes, maxBytes), timeoutMs, signal });
      validatePayload(payload, maxBytes);
      if (!socket.destroyed) socket.end(encodeJsonLine(okResponse(payload)));
    } catch (error) {
      if (!socket.destroyed) {
        // Never echo malformed input or parser messages, which can contain credentials.
        const message = error instanceof SyntaxError ? 'Malformed paste request' : error.message;
        socket.end(encodeJsonLine(errorResponse(error.code || 'paste_failed', message)));
      }
    }
  }
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ path: socketPath, exclusive: true }, () => { server.off('error', reject); resolve(); });
  });
  server.on('error', () => { for (const peer of peers) peer.destroy(); });
  try { await chmod(socketPath, 0o600); ready = true; }
  catch (error) { await new Promise(resolve => server.close(resolve)); throw error; }
  return {
    socketPath,
    close() {
      if (!closed) {
        ready = false;
        closed = new Promise(resolve => server.close(resolve));
        for (const socket of peers) socket.destroy();
        closed = closed.then(() => Promise.allSettled([...tasks])).then(() => undefined);
      }
      return closed;
    },
  };
}

function readRequestLine(socket, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0, settled = false;
    function finish(error, value) {
      if (settled) return;
      settled = true;
      socket.off('data', onData); socket.off('close', onClose); socket.off('end', onClose);
      socket.pause();
      if (error) reject(error); else resolve(value);
    }
    function onClose() { finish(new Error('Connection closed before request')); }
    function onData(chunk) {
      total += chunk.length;
      if (total > limit) { finish(new Error('Paste request exceeds frame limit')); return; }
      const newline = chunk.indexOf(10);
      if (newline < 0) { chunks.push(chunk); return; }
      chunks.push(chunk.subarray(0, newline));
      try { finish(undefined, parseJsonLine(Buffer.concat(chunks))); }
      catch (error) { finish(error); }
    }
    socket.on('data', onData); socket.once('close', onClose); socket.once('end', onClose);
  });
}
