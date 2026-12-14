import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { startPasteDaemon } from '../src/daemon.js';
import { requestPaste } from '../src/client.js';
import { readClipboard } from '../src/clipboard.js';
import { validatePayload, encodeJsonLine, makePasteRequest } from '../src/protocol.js';

async function temp(t) {
  const dir = await mkdtemp('/tmp/ssh-paste-bounds-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
function environment(t, dir, wayland = true) {
  const keys = ['PATH', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'XDG_SESSION_TYPE'];
  const old = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  process.env.PATH = dir;
  if (wayland) process.env.WAYLAND_DISPLAY = 'test';
  t.after(() => { for (const key of keys) old[key] === undefined ? delete process.env[key] : process.env[key] = old[key]; });
}
async function binary(dir, name, body) { await writeFile(path.join(dir, name), `#!${process.execPath}\n${body}`, { mode: 0o700 }); }
async function waitForFile(file) {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    try { return await readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('fake clipboard did not start');
}

test('clipboard process deadline, concurrency, stderr limit and frame limit', async t => {
  const dir = await temp(t); environment(t, dir);
  const marker = path.join(dir, 'child');
  await binary(dir, 'wl-paste', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`);
  const d = await startPasteDaemon({ socketPath: path.join(dir, 's'), token: 'secret', timeoutMs: 500 });
  t.after(() => d.close());
  const first = requestPaste({ socketPath: d.socketPath, token: 'secret', timeoutMs: 1000 });
  const rejected = assert.rejects(first, /closed|timed out|cancelled/);
  const pid = Number(await waitForFile(marker));
  await assert.rejects(requestPaste({ socketPath: d.socketPath, token: 'secret' }), /busy/);
  await rejected;
  // Wait for the killed child to be reaped before inspecting its PID.
  const deadline = Date.now() + 1000;
  let alive = true;
  while (alive && Date.now() < deadline) {
    try { process.kill(pid, 0); await new Promise(resolve => setTimeout(resolve, 5)); }
    catch (error) { assert.equal(error.code, 'ESRCH'); alive = false; }
  }
  assert.equal(alive, false);
  await binary(dir, 'wl-paste', `process.stderr.write('x'.repeat(8193)); setInterval(() => {}, 1000);`);
  await assert.rejects(requestPaste({ socketPath: d.socketPath, token: 'secret' }), /stderr exceeds/);
  const socket = net.createConnection(d.socketPath); socket.on('error', () => {}); await once(socket, 'connect');
  const chunks = []; socket.on('data', b => chunks.push(b));
  const closed = once(socket, 'close'); socket.write('x'.repeat(16385)); await closed;
  assert.match(Buffer.concat(chunks).toString(), /frame limit/);
});

test('close cancels an active clipboard process rather than waiting for the normal deadline', async t => {
  const dir = await temp(t); environment(t, dir);
  const marker = path.join(dir, 'child');
  await binary(dir, 'wl-paste', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'yes'); setInterval(() => {}, 1000);`);
  const d = await startPasteDaemon({ socketPath: path.join(dir, 's'), token: 'secret' }); t.after(() => d.close());
  const request = assert.rejects(requestPaste({ socketPath: d.socketPath, token: 'secret' }), /closed/);
  await waitForFile(marker);
  const start = Date.now(); await d.close();
  assert.ok(Date.now() - start < 1000);
  await request;
});

test('X11 uses only explicit supported targets and never starts Wayland', async t => {
  const dir = await temp(t); environment(t, dir, false);
  await binary(dir, 'wl-paste', 'process.exit(99);');
  await binary(dir, 'xclip', `process.stdout.write(process.argv.includes('TARGETS') ? 'text/uri-list\\nUTF8_STRING\\n' : 'literal file:///etc/passwd');`);
  assert.deepEqual(await readClipboard(), { kind: 'text', text: 'literal file:///etc/passwd' });
});

test('client rejects malformed envelopes, base64, byte counts, MIME, and oversized responses', async t => {
  const dir = await temp(t);
  let response;
  const server = net.createServer(socket => { socket.on('error', () => {}); socket.once('data', () => socket.end(response)); });
  const socketPath = path.join(dir, 's');
  await new Promise(resolve => server.listen(socketPath, resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const value of [
    { version: 2, ok: true, payload: { kind: 'text', text: 'test' } },
    { version: 1, ok: 'true' },
    { version: 1, ok: true, payload: { kind: 'image', mime: 'image/svg+xml', byteLength: 1, dataBase64: 'YQ==' } },
    { version: 1, ok: true, payload: { kind: 'image', mime: 'image/png', byteLength: 1, dataBase64: 'YQ$=' } },
    { version: 1, ok: true, payload: { kind: 'image', mime: 'image/png', byteLength: 2, dataBase64: 'YQ==' } },
    { version: 1, ok: true, payload: { kind: 'text', text: 'a'.repeat(17) } },
  ]) {
    response = JSON.stringify(value) + '\n';
    await assert.rejects(requestPaste({ socketPath, token: 'secret', maxBytes: 16 }));
  }
  response = 'x'.repeat(5000);
  await assert.rejects(requestPaste({ socketPath, token: 'secret', maxBytes: 16 }), /too large/);
  response = JSON.stringify({ version: 1, ok: true, payload: { kind: 'text', text: '\0'.repeat(16) } }) + '\n';
  assert.equal((await requestPaste({ socketPath, token: 'secret', maxBytes: 16 })).text.length, 16);
});

test('connection limit rejects excess idle peers and a connection serves only one request', async t => {
  const dir = await temp(t); environment(t, dir);
  const marker = path.join(dir, 'reads');
  await binary(dir, 'wl-paste', `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'x'); process.stdout.write(process.argv.includes('--list-types') ? 'text/plain\\n' : 'one');`);
  const d = await startPasteDaemon({ socketPath: path.join(dir, 's'), token: 'secret' }); t.after(() => d.close());
  const peers = [];
  for (let i = 0; i < 16; i++) {
    const peer = net.createConnection(d.socketPath); peer.on('error', () => {}); await once(peer, 'connect'); peers.push(peer);
  }
  t.after(() => peers.forEach(peer => peer.destroy()));
  const excess = net.createConnection(d.socketPath); excess.on('error', () => {});
  await once(excess, 'close');
  const chunks = []; peers[0].on('data', chunk => chunks.push(chunk));
  const closed = once(peers[0], 'close');
  const request = encodeJsonLine(makePasteRequest({ token: 'secret' }));
  peers[0].write(request + request);
  await closed;
  assert.equal(Buffer.concat(chunks).toString().trim().split('\n').length, 1);
  assert.equal(await readFile(marker, 'utf8'), 'xx');
});

test('default maximum image validates without recursive regexp limits', () => {
  const bytes = Buffer.alloc(20 * 1024 * 1024);
  validatePayload({ kind: 'image', mime: 'image/png', byteLength: bytes.length, dataBase64: bytes.toString('base64') });
});
