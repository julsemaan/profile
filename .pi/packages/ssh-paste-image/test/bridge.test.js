import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod, lstat, symlink, readFile, access } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { startPasteDaemon } from '../src/daemon.js';
import { requestPaste } from '../src/client.js';
import { validatePayload, encodeJsonLine, makePasteRequest } from '../src/protocol.js';
import { payloadToEditorText } from '../src/save-payload.js';
import { loadRuntimeSettings } from '../src/settings.js';
import extension from '../index.js';

const token = 'test-secret';
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';
const png = { kind: 'image', mime: 'image/png', byteLength: Buffer.byteLength(pngBase64, 'base64'), dataBase64: pngBase64 };
async function temp(t) {
  const dir = await mkdtemp('/tmp/ssh-paste-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function fakeClipboard(t, dir, body) {
  const script = `#!${process.execPath}\n${body}\n`;
  await writeFile(path.join(dir, 'wl-paste'), script, { mode: 0o700 });
  await writeFile(path.join(dir, 'xclip'), `#!${process.execPath}\nprocess.exit(99);`, { mode: 0o700 });
  const previous = { PATH: process.env.PATH, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY };
  process.env.PATH = dir;
  process.env.WAYLAND_DISPLAY = 'test';
  t.after(() => { for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value; });
}
async function daemon(t, dir, options = {}) {
  const d = await startPasteDaemon({ socketPath: path.join(dir, 'paste.sock'), token, ...options });
  t.after(() => d.close());
  return d;
}
async function raw(socketPath, data) {
  const s = net.createConnection(socketPath);
  s.on('error', () => {});
  await once(s, 'connect');
  const chunks = [];
  s.on('data', b => chunks.push(b));
  const closed = once(s, 'close');
  if (data) s.write(data);
  await closed;
  return Buffer.concat(chunks).toString();
}

test('auth precedes clipboard reads; malformed/disconnected peers do not break daemon', async t => {
  const dir = await temp(t);
  const marker = path.join(dir, 'read');
  await fakeClipboard(t, dir, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'yes'); process.stdout.write(process.argv.includes('--list-types') ? 'text/plain\\n' : 'hello');`);
  const d = await daemon(t, dir, { timeoutMs: 400 });
  const s = net.createConnection(d.socketPath); s.on('error', () => {});
  await once(s, 'connect'); s.destroy();
  assert.match(await raw(d.socketPath, encodeJsonLine(makePasteRequest({ token: 'wrong' }))), /unauthorized/);
  await raw(d.socketPath, '{bad}\n');
  await assert.rejects(access(marker));
  assert.equal((await requestPaste({ socketPath: d.socketPath, token })).text, 'hello');
  assert.equal((await lstat(d.socketPath)).mode & 0o777, 0o600);
});

test('exclusive socket bind and unsafe parents fail without deleting existing paths', async t => {
  const dir = await temp(t);
  const d = await daemon(t, dir);
  await assert.rejects(startPasteDaemon({ socketPath: d.socketPath, token }), /EADDRINUSE/);
  await chmod(dir, 0o755);
  await assert.rejects(startPasteDaemon({ socketPath: path.join(dir, 'other'), token }), /private/);
  await chmod(dir, 0o700);
  await symlink(dir, path.join(dir, 'alias'));
  await assert.rejects(startPasteDaemon({ socketPath: path.join(dir, 'alias', 'other'), token }), /private|symlink/);
});

test('empty Wayland never falls through to X11; oversize is explicit; URI lists are not read', async t => {
  const dir = await temp(t);
  await fakeClipboard(t, dir, `process.stdout.write('');`);
  const d = await daemon(t, dir, { maxBytes: 16 });
  await assert.rejects(requestPaste({ socketPath: d.socketPath, token }), /no supported/);
  await writeFile(path.join(dir, 'wl-paste'), `#!${process.execPath}\nprocess.stdout.write(process.argv.includes('--list-types') ? 'text/plain\\n' : 'a'.repeat(17));`, { mode: 0o700 });
  await assert.rejects(requestPaste({ socketPath: d.socketPath, token }), /exceeds/);
  await writeFile(path.join(dir, 'wl-paste'), `#!${process.execPath}\nif (!process.argv.includes('--list-types')) process.exit(99); process.stdout.write('text/uri-list\\n');`, { mode: 0o700 });
  await assert.rejects(requestPaste({ socketPath: d.socketPath, token }), /no supported/);
});

test('SIGTERM and SIGINT close idle/malformed connections and remove socket within deadline', async t => {
  const dir = await temp(t);
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const socketPath = path.join(dir, `${signal}.sock`);
    const child = spawn(process.execPath, [new URL('../daemon-cli.js', import.meta.url).pathname, socketPath], { env: { ...process.env, PI_PASTE_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill('SIGKILL'));
    await once(child.stdout, 'data');
    const rejected = net.createConnection(socketPath); rejected.on('error', () => {}); await once(rejected, 'connect');
    rejected.write(encodeJsonLine(makePasteRequest({ token: 'wrong' }))); rejected.destroy();
    assert.match(await raw(socketPath, encodeJsonLine(makePasteRequest({ token: 'wrong' }))), /unauthorized/);
    assert.equal(child.exitCode, null);
    const idle = net.createConnection(socketPath); idle.on('error', () => {}); await once(idle, 'connect');
    const malformed = net.createConnection(socketPath); malformed.on('error', () => {}); await once(malformed, 'connect'); malformed.write('{');
    const exited = once(child, 'exit'); child.kill(signal);
    const timer = setTimeout(() => child.kill('SIGKILL'), 1500);
    const [code, sig] = await exited; clearTimeout(timer);
    idle.destroy(); malformed.destroy();
    assert.equal(code, 0); assert.equal(sig, null);
    await assert.rejects(access(socketPath));
  }
});

test('reject malformed payloads and private save directory violations', async t => {
  for (const bad of [{ ...png, mime: 'application/pdf' }, { ...png, dataBase64: '!!!!' }, { ...png, byteLength: 1 }, { ...png, mime: ['image/png'] }, { kind: 'files', files: [png] }]) assert.throws(() => validatePayload(bad));
  assert.throws(() => validatePayload(png, 7), /exceeds/);
  assert.throws(() => validatePayload({ kind: 'text', text: '123' }, 2), /exceeds/);
  const dir = await temp(t);
  await chmod(dir, 0o755);
  await assert.rejects(payloadToEditorText(png, { outputDir: dir }), /private/);
  await chmod(dir, 0o700);
  const result = await payloadToEditorText(png, { outputDir: dir });
  assert.match(result.editorText, /^\n\/tmp\/.*\.png\n$/);
  assert.equal((await lstat(result.savedFiles[0].path)).mode & 0o777, 0o600);
  await symlink(dir, path.join(dir, 'alias'));
  await assert.rejects(payloadToEditorText(png, { outputDir: path.join(dir, 'alias') }), /private|symlink/);
});

test('extension rotates metadata and attaches saved images only on interactive submission', async t => {
  const dir = await temp(t);
  const previous = process.env.PI_PASTE_DIR;
  process.env.PI_PASTE_DIR = dir;
  t.after(() => previous === undefined ? delete process.env.PI_PASTE_DIR : process.env.PI_PASTE_DIR = previous);
  const commands = new Map(), shortcuts = new Map(), events = new Map(), inserted = [], errors = [], restored = [];
  extension({ on: (name, handler) => events.set(name, handler), registerCommand: (name, options) => commands.set(name, options), registerShortcut: (name, options) => shortcuts.set(name, options) });
  assert.deepEqual([...commands.keys()], ['ssh-paste']);
  assert.deepEqual([...shortcuts.keys()].sort(), ['alt+shift+v', 'ctrl+alt+v']);
  const ctx = { cwd: '/unrelated-project', isProjectTrusted: () => true, ui: { setEditorText: text => restored.push(text), pasteToEditor: text => inserted.push(text), notify: (text, kind) => { if (kind === 'error') errors.push(text); } } };
  await commands.get('ssh-paste').handler('', ctx);
  assert.match(errors.pop(), /connection.json/);
  await fakeClipboard(t, dir, `process.stdout.write(process.argv.includes('--list-types') ? 'text/plain\\n' : 'unmodified text\\n');`);
  const first = await daemon(t, dir);
  await writeFile(path.join(dir, 'connection.json'), JSON.stringify({ socketPath: first.socketPath, token }), { mode: 0o600 });
  await shortcuts.get('alt+shift+v').handler(ctx);
  assert.equal(inserted.pop(), 'unmodified text\n');
  assert.deepEqual(await events.get('input')({ source: 'interactive', text: 'unmodified text\n' }, ctx), { action: 'continue' });
  const second = await startPasteDaemon({ socketPath: path.join(dir, 'second.sock'), token: 'rotated' }); t.after(() => second.close());
  await writeFile(path.join(dir, 'connection.json'), JSON.stringify({ socketPath: second.socketPath, token: 'rotated' }));
  await writeFile(path.join(dir, 'wl-paste'), `#!${process.execPath}\nprocess.stdout.write(process.argv.includes('--list-types') ? 'image/png\\n' : Buffer.from('${png.dataBase64}', 'base64'));`, { mode: 0o700 });
  await shortcuts.get('ctrl+alt+v').handler(ctx);
  assert.equal(errors.length, 0);
  const imagePath = inserted.pop().trim();
  assert.ok(imagePath.startsWith('/tmp/')); assert.ok(!imagePath.includes('@'));
  assert.deepEqual(await readFile(imagePath), Buffer.from(png.dataBase64, 'base64'));
  // Pasting only edits the input. The fake API has no sendUserMessage method.
  assert.equal(inserted.length, 0);
  // Submission must work without contacting the daemon or reading clipboard again.
  await first.close(); await second.close();
  const input = events.get('input');
  assert.equal(typeof input, 'function');
  const existing = { type: 'image', data: 'existing', mimeType: 'image/jpeg' };
  const submitted = { source: 'interactive', text: `Describe this\n${imagePath}\nplease`, images: [existing] };
  const expected = { action: 'transform', text: submitted.text, images: [existing, { type: 'image', data: png.dataBase64, mimeType: png.mime }] };
  assert.deepEqual(await input(submitted, ctx), expected);
  assert.deepEqual(await input(submitted, ctx), expected, 'auth-failure and cancelled-submission retries retain the attachment');
  for (const text of ['path removed', '/tmp/arbitrary-typed-image.png', `@${imagePath}`, `${imagePath}.suffix`]) {
    assert.deepEqual(await input({ source: 'interactive', text }, ctx), { action: 'continue' });
  }
  await rm(imagePath);
  // A missing file would fail any attempted read, but non-interactive inputs ignore it.
  for (const source of ['rpc', 'extension']) assert.deepEqual(await input({ ...submitted, source }, ctx), { action: 'continue' });
  assert.deepEqual(await input(submitted, ctx), { action: 'handled' });
  assert.match(errors.pop(), /attach/i);
  assert.equal(restored.pop(), submitted.text);
  await writeFile(imagePath, Buffer.from(png.dataBase64, 'base64'), { mode: 0o600 });
  assert.deepEqual(await input(submitted, ctx), expected);
  await chmod(imagePath, 0o644);
  assert.deepEqual(await input(submitted, ctx), { action: 'handled' });
  await chmod(imagePath, 0o600);
  await writeFile(imagePath, Buffer.alloc(20 * 1024 * 1024 + 1));
  assert.deepEqual(await input(submitted, ctx), { action: 'handled' });
  await rm(imagePath);
  await symlink(path.join(dir, 'never-read.png'), imagePath);
  assert.deepEqual(await input(submitted, ctx), { action: 'handled' });
  await events.get('session_shutdown')({ reason: 'new' }, ctx);
  assert.deepEqual(await input(submitted, ctx), { action: 'continue' }, 'session replacement clears saved path records');
  await rm(imagePath);
});

test('metadata rejects outside paths, traversal, socket symlinks, permissive files, and files over 4 KiB', async t => {
  const dir = await temp(t);
  const previous = process.env.PI_PASTE_DIR;
  process.env.PI_PASTE_DIR = dir;
  t.after(() => previous === undefined ? delete process.env.PI_PASTE_DIR : process.env.PI_PASTE_DIR = previous);
  const d = await daemon(t, dir);
  const file = path.join(dir, 'connection.json');
  const save = socketPath => writeFile(file, JSON.stringify({ socketPath, token }), { mode: 0o600 });
  await save('/tmp/outside.sock');
  await assert.rejects(loadRuntimeSettings(), /inside PI_PASTE_DIR/);
  await save(`${dir}/../${path.basename(dir)}/paste.sock`);
  await assert.rejects(loadRuntimeSettings(), /inside PI_PASTE_DIR/);
  await symlink(d.socketPath, path.join(dir, 'alias.sock'));
  await save(path.join(dir, 'alias.sock'));
  await assert.rejects(loadRuntimeSettings(), /non-symlink/);
  await save(d.socketPath); await chmod(file, 0o644);
  await assert.rejects(loadRuntimeSettings(), /private/);
  await chmod(file, 0o600);
  await writeFile(file, ' '.repeat(4097));
  await assert.rejects(loadRuntimeSettings(), /4096/);
  await rm(file); await writeFile(path.join(dir, 'real.json'), JSON.stringify({ socketPath: d.socketPath, token }), { mode: 0o600 });
  await symlink(path.join(dir, 'real.json'), file);
  await assert.rejects(loadRuntimeSettings(), { code: 'ELOOP' });
  await rm(file); await save(path.join(dir, 'missing.sock'));
  await assert.rejects(loadRuntimeSettings(), /socket missing or disconnected/);
});
