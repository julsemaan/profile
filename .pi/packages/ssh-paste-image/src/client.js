import net from "node:net";
import { encodeJsonLine, makePasteRequest, parseJsonLine, validatePayload, MAX_BYTES, TIMEOUT_MS, PROTOCOL_VERSION } from "./protocol.js";

export async function requestPaste({ socketPath, token, maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > TIMEOUT_MS) throw new Error('Invalid paste limits');
  if (typeof socketPath !== 'string' || !socketPath.startsWith('/') || socketPath.includes('\0')) {
    throw new Error('Paste socket is missing. Reconnect the paste bridge.');
  }
  if (typeof token !== 'string' || !token.trim() || Buffer.byteLength(token) > 4096) {
    throw new Error('Paste authentication is missing. Reconnect the paste bridge.');
  }

  const response = await callSocket(socketPath, makePasteRequest({ token, maxBytes }), {
    timeoutMs,
    readLimit: responseReadLimit(maxBytes),
  });

  if (!response || typeof response !== "object" || response.version !== PROTOCOL_VERSION || typeof response.ok !== 'boolean') {
    throw new Error("invalid daemon response");
  }
  if (!response.ok) {
    throw new Error(typeof response.error === 'string' ? response.error.slice(0, 512) : 'paste daemon returned an error');
  }
  validatePayload(response.payload, maxBytes);
  return response.payload;
}

function responseReadLimit(maxBytes) {
  // JSON escaping can use six bytes per text byte.
  return Math.max(6 * maxBytes, 4 * Math.ceil(maxBytes / 3)) + 4096;
}

function callSocket(socketPath, request, { timeoutMs, readLimit }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    let settled = false;
    let timer;
    let total = 0;
    const chunks = [];

    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    }

    timer = setTimeout(() => {
      finish(new Error(`paste daemon timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    socket.once("connect", () => {
      socket.write(encodeJsonLine(request));
    });

    socket.on("data", (chunk) => {
      total += chunk.length;
      if (total > readLimit) {
        finish(new Error("paste daemon response is too large"));
        return;
      }

      const newline = chunk.indexOf(0x0a);
      if (newline === -1) {
        chunks.push(chunk);
        return;
      }

      chunks.push(chunk.subarray(0, newline));
      try {
        finish(undefined, parseJsonLine(Buffer.concat(chunks)));
      } catch (error) {
        finish(error);
      }
    });

    socket.once("error", (error) => {
      finish(new Error(`Paste socket missing or disconnected (${error.code || 'connection failed'}). Reconnect the paste bridge.`));
    });

    socket.once("end", () => {
      if (!settled) finish(new Error("paste daemon closed before sending a response"));
    });
  });
}
