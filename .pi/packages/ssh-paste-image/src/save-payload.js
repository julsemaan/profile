import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validatePayload, IMAGE_EXTENSIONS } from './protocol.js';
import { privateDirectory } from './private-path.js';

export async function payloadToEditorText(payload, { outputDir = `/tmp/pi-ssh-paste-image-${process.getuid()}` } = {}) {
  validatePayload(payload);
  if (payload.kind === 'text') return { editorText: payload.text, savedFiles: [] };
  const resolved = path.resolve(outputDir);
  if (!resolved.startsWith('/tmp/')) throw new Error('Paste images must be saved under /tmp');
  const directory = await privateDirectory(resolved, { create: true });
  const filePath = path.join(directory, `pi-clipboard-${randomUUID()}.${IMAGE_EXTENSIONS[payload.mime]}`);
  const data = Buffer.from(payload.dataBase64, 'base64');
  await writeFile(filePath, data, { flag: 'wx', mode: 0o600 });
  return {
    // Pi's native clipboard inserts a bare absolute image path, not an @ reference.
    // Newlines separate it from text at either side of the current editor cursor.
    editorText: `\n${filePath}\n`,
    savedFiles: [{ path: filePath, byteLength: data.length, mime: payload.mime }],
    notification: `SSH paste: saved ${payload.mime}, ${data.length} bytes`,
  };
}
