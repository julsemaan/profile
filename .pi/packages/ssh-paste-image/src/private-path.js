import { constants } from 'node:fs';
import { lstat, realpath, mkdir, open } from 'node:fs/promises';
import path from 'node:path';

export async function privateDirectory(directory, { create = false } = {}) {
  const resolved = path.resolve(directory);
  if (create) {
    try { await mkdir(resolved, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const info = await lstat(resolved);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700 || await realpath(resolved) !== resolved) {
    throw new Error('Paste directory must be private, owned, mode 0700, and non-symlink');
  }
  return resolved;
}

export async function readConnection(directory) {
  const dir = await privateDirectory(directory);
  const file = await open(path.join(dir, 'connection.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600 || info.size > 4096) throw new Error('connection.json must be a private owned file, mode 0600, at most 4096 bytes');
    const bytes = Buffer.alloc(4097);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 4096) throw new Error('connection.json is too large');
    try { return JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')); }
    catch { throw new Error('connection.json is invalid JSON'); }
  } finally { await file.close(); }
}
