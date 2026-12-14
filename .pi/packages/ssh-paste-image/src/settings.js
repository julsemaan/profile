import path from 'node:path';
import { lstat } from 'node:fs/promises';
import { readConnection } from './private-path.js';
import { MAX_BYTES, TIMEOUT_MS } from './protocol.js';

export function isPasteBridgeConfigured() {
  return Boolean(process.env.PI_PASTE_DIR || (process.env.PI_PASTE_SOCK && process.env.PI_PASTE_TOKEN));
}

export async function loadRuntimeSettings() {
  let connection;
  if (process.env.PI_PASTE_DIR) {
    try { connection = await readConnection(process.env.PI_PASTE_DIR); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('Paste connection.json is missing. Reconnect the paste bridge.');
      throw error;
    }
  } else {
    connection = { socketPath: process.env.PI_PASTE_SOCK, token: process.env.PI_PASTE_TOKEN };
  }
  if (!connection || typeof connection.socketPath !== 'string' || !path.isAbsolute(connection.socketPath) || connection.socketPath.includes('\0')) throw new Error('Paste socketPath must be an absolute Unix socket path');
  if (process.env.PI_PASTE_DIR) {
    if (connection.socketPath !== path.resolve(connection.socketPath) || path.dirname(connection.socketPath) !== path.resolve(process.env.PI_PASTE_DIR)) throw new Error('Paste socketPath must remain inside PI_PASTE_DIR');
    let socket;
    try { socket = await lstat(connection.socketPath); }
    catch { throw new Error('Paste socket missing or disconnected. Reconnect the paste bridge.'); }
    if (!socket.isSocket() || socket.isSymbolicLink()) throw new Error('Paste socket must be a non-symlink Unix socket inside PI_PASTE_DIR');
  }
  if (typeof connection.token !== 'string' || !connection.token.trim() || Buffer.byteLength(connection.token) > 4096) throw new Error('Paste token missing or invalid. Reconnect the paste bridge.');
  return { socketPath: connection.socketPath, token: connection.token, maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS };
}
