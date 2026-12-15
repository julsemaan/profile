import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { MAX_BYTES, validatePayload } from './src/protocol.js';
import { requestPaste } from './src/client.js';
import { payloadToEditorText } from './src/save-payload.js';
import { isPasteBridgeConfigured, loadRuntimeSettings } from './src/settings.js';

export default function piSshPasteImage(pi) {
  let busy = false;
  const savedImages = new Map();
  pi.on('session_shutdown', () => savedImages.clear());
  pi.on('input', async (event, ctx) => {
    if (event.source !== 'interactive') return { action: 'continue' };
    const tokens = new Set(event.text.split(/\s+/));
    const images = [];
    try {
      for (const [filePath, metadata] of savedImages) {
        if (!tokens.has(filePath)) continue;
        const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const info = await file.stat();
          if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600 || info.size > MAX_BYTES || info.size !== metadata.byteLength) throw new Error('Saved image must remain a private owned file with its original size');
          const buffer = Buffer.alloc(info.size + 1);
          let total = 0;
          while (total < buffer.length) {
            const { bytesRead } = await file.read(buffer, total, buffer.length - total, total);
            if (!bytesRead) break;
            total += bytesRead;
          }
          const data = buffer.subarray(0, total).toString('base64');
          validatePayload({ kind: 'image', mime: metadata.mime, byteLength: metadata.byteLength, dataBase64: data });
          images.push({ type: 'image', data, mimeType: metadata.mime });
        } finally { await file.close(); }
      }
    } catch (error) {
      ctx.ui.notify(`SSH paste could not attach saved image: ${error.message}`, 'error');
      ctx.ui.setEditorText(event.text);
      return { action: 'handled' };
    }
    // Keep only path metadata between calls so a failed/cancelled submit can retry.
    return images.length ? { action: 'transform', text: event.text, images: [...(event.images ?? []), ...images] } : { action: 'continue' };
  });
  async function paste(ctx) {
    if (busy) return;
    busy = true;
    try {
      const settings = await loadRuntimeSettings();
      const payload = await requestPaste(settings);
      const result = await payloadToEditorText(payload);
      ctx.ui.pasteToEditor(result.editorText);
      for (const file of result.savedFiles) savedImages.set(file.path, { mime: file.mime, byteLength: file.byteLength });
      if (result.notification) ctx.ui.notify(result.notification, 'info');
    } catch (error) {
      ctx.ui.notify(`SSH paste failed: ${error instanceof Error ? error.message : 'unknown error'}`, 'error');
    } finally { busy = false; }
  }
  if (isPasteBridgeConfigured()) {
    for (const key of ['alt+shift+v', 'ctrl+alt+v']) {
      pi.registerShortcut(key, { description: 'Paste local clipboard over SSH', handler: paste });
    }
  }
  pi.registerCommand('ssh-paste', { description: 'Paste local clipboard over SSH', handler: async (_args, ctx) => paste(ctx) });
}
