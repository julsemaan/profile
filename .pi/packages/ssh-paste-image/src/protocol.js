import { timingSafeEqual } from 'node:crypto';

export const MAX_BYTES = 20 * 1024 * 1024;
export const TIMEOUT_MS = 10_000;
export const IMAGE_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
export const PROTOCOL_VERSION = 1;
export const REQUEST_METHOD = "paste.get";

export function encodeJsonLine(value) {
  return `${JSON.stringify(value)}\n`;
}

export function parseJsonLine(line) {
  const text = Buffer.isBuffer(line) ? line.toString("utf8") : String(line);
  return JSON.parse(text.trimEnd());
}

export function makePasteRequest({ token, maxBytes } = {}) {
  return {
    version: PROTOCOL_VERSION,
    method: REQUEST_METHOD,
    token,
    maxBytes,
  };
}

export function okResponse(payload) {
  return {
    version: PROTOCOL_VERSION,
    ok: true,
    payload,
  };
}

export function errorResponse(code, message) {
  return {
    version: PROTOCOL_VERSION,
    ok: false,
    code,
    error: message,
  };
}

export function validateRequest(request, expectedToken) {
  if (!request || typeof request !== "object") {
    throw protocolError("invalid_request", "request must be an object");
  }
  if (request.version !== PROTOCOL_VERSION) {
    throw protocolError("protocol_version_mismatch", 'unsupported protocol version');
  }
  if (request.method !== REQUEST_METHOD) {
    throw protocolError("unknown_method", 'unknown method');
  }
  if (!expectedToken) {
    throw protocolError("token_not_configured", "local daemon token is not configured");
  }
  const received = Buffer.from(typeof request.token === 'string' ? request.token : '');
  const expected = Buffer.from(expectedToken);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    throw protocolError("unauthorized", "invalid paste token");
  }
}

export function validatePayload(payload, maxBytes = MAX_BYTES) {
  if (!payload || typeof payload !== "object") {
    throw protocolError("invalid_payload", "payload must be an object");
  }

  if (payload.kind === "text") {
    if (typeof payload.text !== "string") {
      throw protocolError("invalid_payload", "text payload missing text");
    }
    if (Buffer.byteLength(payload.text, 'utf8') > maxBytes) throw protocolError('too_large', 'clipboard text exceeds maxBytes');
    return;
  }

  if (payload.kind === "image") {
    validateBinaryItem(payload, maxBytes);
    return;
  }

  throw protocolError("unsupported_payload", 'unsupported payload kind');
}

function validateBinaryItem(item, maxBytes) {
  if (!item || typeof item !== "object") {
    throw protocolError("invalid_payload", "binary item must be an object");
  }
  if (typeof item.dataBase64 !== "string" || item.dataBase64.length === 0) {
    throw protocolError("invalid_payload", "binary item missing dataBase64");
  }
  if (item.filename !== undefined && typeof item.filename !== "string") {
    throw protocolError("invalid_payload", "binary item filename must be a string");
  }
  if (typeof item.mime !== 'string' || !Object.hasOwn(IMAGE_EXTENSIONS, item.mime)) throw protocolError('invalid_payload', 'unsupported image MIME');
  const base64 = item.dataBase64;
  if (base64.length > 4 * Math.ceil(maxBytes / 3)) throw protocolError('too_large', 'clipboard image exceeds maxBytes');
  if (base64.length % 4 !== 0) throw protocolError('invalid_payload', 'invalid image base64');
  const data = Buffer.from(base64, 'base64');
  if (data.length > maxBytes) throw protocolError('too_large', 'clipboard image exceeds maxBytes');
  if (data.toString('base64') !== base64 || item.byteLength !== data.length) throw protocolError('invalid_payload', 'image byteLength or base64 mismatch');
}

function protocolError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
