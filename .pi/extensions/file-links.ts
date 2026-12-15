import { realpathSync, statSync } from "node:fs";
import { posix } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Mount = { host: string; container: string };

// The wrapper publishes only workspace binds, as base64-encoded NUL-separated pairs.
export function decodeMounts(encoded: string | undefined): Mount[] {
  if (!encoded) return [];
  const fields = Buffer.from(encoded, "base64").toString("utf8").split("\0");
  if (fields.pop() !== "" || fields.length % 2) return [];
  const mounts: Mount[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    if (!posix.isAbsolute(fields[i]) || !posix.isAbsolute(fields[i + 1])) return [];
    mounts.push({ host: posix.resolve(fields[i]), container: posix.resolve(fields[i + 1]) });
  }
  return mounts;
}

export function translatePath(path: string, mounts: Mount[]): string | undefined {
  let mount: Mount | undefined;
  for (const candidate of mounts) {
    const { container } = candidate;
    if ((path === container || path.startsWith(container === "/" ? "/" : `${container}/`)) &&
        (!mount || container.length >= mount.container.length)) mount = candidate;
  }
  return mount ? posix.join(mount.host, posix.relative(mount.container, path)) : undefined;
}

function fileUri(reference: string, cwd: string, mounts: Mount[], code = false): string | undefined {
  if (/[\r\n\0]/.test(reference)) return;
  const match = /^(.*?)(?::([1-9]\d*))?$/.exec(reference)!;
  const [, filename, line] = match;
  if (!filename || /^(?:[a-z][\w+.-]*:\/\/|www\.)/i.test(filename)) return;
  // Bare words are candidates only in code spans, not in prose.
  if (!code && !filename.includes("/") && (filename.includes("@") || !/^(?:[^.].*\.[\p{L}_][\p{L}\p{N}_.+-]*|\.[\p{L}_-][\p{L}\p{N}_.-]*)$/u.test(filename))) return;
  // Let the filesystem follow symlinks before resolving parent segments.
  const candidate = posix.isAbsolute(filename) ? filename : `${cwd.replace(/\/$/, "")}/${filename}`;
  if (!translatePath(candidate, mounts)) return;
  let host: string | undefined;
  try {
    const target = realpathSync.native(candidate);
    host = translatePath(target, mounts);
    if (!host || !statSync(target).isFile()) return;
  } catch {
    return;
  }
  const path = host.split("/").map((part) => encodeURIComponent(part).replace(/[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
  return `letee-open://${path}${line ? `?line=${line}` : ""}`;
}

function label(text: string): string {
  return text.replace(/[\\[\]*_`]/g, "\\$&");
}

function prose(text: string, cwd: string, mounts: Mount[]): string {
  return text.replace(/(?:(?:[a-z][\w+.-]*:\/\/|www\.)[^\s<>]+)|(?:[\p{L}\p{N}_@.~/-][^\s<>`"'\[\]*|]*)/giu, (candidate, offset) => {
    if ((offset > 0 && /[\p{L}\p{N}_\\*]/u.test(text[offset - 1])) || text[offset + candidate.length] === "*") return candidate;
    let path = candidate.replace(/[.,;!:]+$/, "");
    while (path.endsWith(")") && (path.match(/\)/g)?.length ?? 0) > (path.match(/\(/g)?.length ?? 0)) path = path.slice(0, -1);
    const uri = fileUri(path, cwd, mounts);
    return uri ? `[${label(path)}](<${uri}>)${candidate.slice(path.length)}` : candidate;
  });
}

// Skip bracketed text and its balanced destination, including reference links.
function bracketEnd(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") { i++; continue; }
    if (text[i] === open) depth++;
    if (text[i] === close && --depth === 0) return i + 1;
  }
  return text.length;
}

function inline(text: string, cwd: string, mounts: Mount[]): string {
  let result = "";
  let plainStart = 0;
  let i = 0;
  const urls = /\b(?:[a-z][\w+.-]*:\/\/|www\.)[^\s<>]+/gi;
  let url = urls.exec(text);
  while (i < text.length) {
    while (url && url.index < i) url = urls.exec(text);
    if (url?.index === i) {
      result += prose(text.slice(plainStart, i), cwd, mounts) + url[0];
      i = plainStart = i + url[0].length;
      continue;
    }
    if (!"`[<\"'".includes(text[i])) { i++; continue; }
    if (text[i] === '"' || text[i] === "'") {
      const end = text.indexOf(text[i], i + 1);
      const reference = text.slice(i + 1, end);
      const uri = end > i && !/^[\s]*\[|[`<>]|\[[\s\S]*\](?:\(|\[)/.test(reference) ? fileUri(reference, cwd, mounts) : undefined;
      if (!uri) { i++; continue; }
      result += prose(text.slice(plainStart, i), cwd, mounts) + `${text[i]}[${label(reference)}](<${uri}>)${text[i]}`;
      i = plainStart = end + 1;
      continue;
    }
    result += prose(text.slice(plainStart, i), cwd, mounts);
    const start = i;
    if (text[i] === "`") {
      const ticks = /^`+/.exec(text.slice(i))![0];
      const runs = /`+/g;
      runs.lastIndex = i + ticks.length;
      let closing: RegExpExecArray | null;
      do { closing = runs.exec(text); } while (closing && closing[0].length !== ticks.length);
      if (!closing) return result + text.slice(i);
      const end = closing.index;
      const original = text.slice(i, end + ticks.length);
      let reference = text.slice(i + ticks.length, end);
      if (reference.startsWith(" ") && reference.endsWith(" ") && /\S/.test(reference)) reference = reference.slice(1, -1);
      const uri = fileUri(reference, cwd, mounts, true);
      let code = original;
      if (uri && reference.includes("`")) {
        // Longer delimiters also avoid marked's nested-backtick link ambiguity.
        const delimiter = "`".repeat(1 + Math.max(...Array.from(reference.matchAll(/`+/g), (run) => run[0].length)));
        code = `${delimiter} ${reference} ${delimiter}`;
      }
      result += uri ? `[${code}](<${uri}>)` : original;
      i = end + ticks.length;
    } else if (text[i] === "[") {
      i = bracketEnd(text, i, "[", "]");
      if (text[i] === "(") i = bracketEnd(text, i, "(", ")");
      else if (text[i] === "[") i = bracketEnd(text, i, "[", "]");
      result += text.slice(start, i);
    } else {
      const end = text.indexOf(">", i + 1);
      i = end === -1 ? text.length : end + 1;
      result += text.slice(start, i);
    }
    plainStart = i;
  }
  return result + prose(text.slice(plainStart), cwd, mounts);
}

export function linkFiles(markdown: string, cwd: string, mounts: Mount[]): string {
  if (!mounts.length) return markdown;
  let fence: string | undefined;
  let reference = false;
  let pending = "";
  let result = "";
  for (const line of markdown.split(/(?<=\n)/)) {
    let unquoted = line;
    let previous: string;
    do {
      previous = unquoted;
      unquoted = unquoted.replace(/^ {0,3}(?:> ?|(?:[-+*]|\d+[.)]) +)/, "");
    } while (unquoted !== previous);
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(unquoted)?.[1];
    if (/^ {0,3}\[[^\]]+\]:/.test(unquoted)) reference = true;
    else if (/^\S/.test(unquoted)) reference = false;
    if (fence || marker || reference || /^(?: {4}|\t)/.test(unquoted)) {
      result += inline(pending, cwd, mounts) + line;
      pending = "";
      if (!fence && marker) fence = marker;
      else if (fence && marker && marker[0] === fence[0] && marker.length >= fence.length && /^\s*$/.test(unquoted.slice(unquoted.indexOf(marker) + marker.length))) fence = undefined;
    } else {
      pending += line;
    }
  }
  return result + inline(pending, cwd, mounts);
}

export default function (pi: ExtensionAPI) {
  const mounts = decodeMounts(process.env.PI_FILE_LINK_MOUNTS);
  let cwd = process.cwd();
  pi.on("session_start", (_event, ctx) => { cwd = ctx.cwd; });
  pi.registerMarkdownTransformer((markdown) => linkFiles(markdown, cwd, mounts), {
    messageTypes: ["assistant"],
  });
}
