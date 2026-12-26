import { realpathSync, statSync } from "node:fs";
import { posix } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Mount = { host: string; container: string };
type LinkTui = {
  hyperlink: (label: string, uri: string) => string;
  getCapabilities: () => { hyperlinks: boolean };
};
type FormatPath = (reference: string, code?: boolean) => string | undefined;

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
  if (/[\p{Cc}\u2028\u2029]/u.test(reference)) return;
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
  return `mux15-open://${path}${line ? `?line=${line}` : ""}`;
}

function prose(text: string, start: number, end: number, formatPath: FormatPath): string {
  return text.slice(start, end).replace(/(?:(?:[a-z][\w+.-]*:\/\/|www\.)[^\s<>]+)|(?:[\p{L}\p{N}_@.~/-][^\s<>`"'\[\]*|]*)/giu, (candidate, offset) => {
    const index = start + offset;
    if ((offset > 0 && /[\p{L}\p{N}_\\*]/u.test(text[index - 1])) || text[index + candidate.length] === "*") return candidate;
    let path = candidate.replace(/[.,;!:]+$/, "");
    while (path.endsWith(")") && (path.match(/\)/g)?.length ?? 0) > (path.match(/\(/g)?.length ?? 0)) path = path.slice(0, -1);
    // Adjacent backticks would merge this code span with an existing delimiter.
    if (text[index - 1] === "`" || text[index + path.length] === "`") return candidate;
    const link = formatPath(path);
    return link ? link + candidate.slice(path.length) : candidate;
  });
}

// Skip bracketed text and its balanced destination, including reference links.
function bracketEnd(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  const destinationPart = open === "(" ? /<(?:\\[^\n]|[^\\<>\n])*>|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/y : undefined;
  const destinationStart = destinationPart ? start + 1 + /^\s*/.exec(text.slice(start + 1))![0].length : -1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") { i++; continue; }
    if (destinationPart && depth === 1 && (text[i] === "<" ? i === destinationStart :
        (text[i] === '"' || text[i] === "'") && /\s/.test(text[i - 1]))) {
      destinationPart.lastIndex = i;
      if (destinationPart.test(text)) {
        i = destinationPart.lastIndex - 1;
        continue;
      }
    }
    if (text[i] === open) depth++;
    if (text[i] === close && --depth === 0) return i + 1;
  }
  return text.length;
}

function inline(text: string, formatPath: FormatPath): string {
  let result = "";
  let plainStart = 0;
  let i = 0;
  const urls = /\b(?:[a-z][\w+.-]*:\/\/|www\.)[^\s<>]+/gi;
  let url = urls.exec(text);
  while (i < text.length) {
    while (url && url.index < i) url = urls.exec(text);
    if (url?.index === i) {
      result += prose(text, plainStart, i, formatPath) + url[0];
      i = plainStart = i + url[0].length;
      continue;
    }
    if (!"`[<\"'".includes(text[i])) { i++; continue; }
    if (text[i] === '"' || text[i] === "'") {
      const end = text.indexOf(text[i], i + 1);
      const reference = text.slice(i + 1, end);
      const link = end > i && !/^[\s]*\[|[`<>]|\[[\s\S]*\](?:\(|\[)/.test(reference) ? formatPath(reference) : undefined;
      if (!link) { i++; continue; }
      result += prose(text, plainStart, i, formatPath) + `${text[i]}${link}${text[i]}`;
      i = plainStart = end + 1;
      continue;
    }
    result += prose(text, plainStart, i, formatPath);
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
      result += formatPath(reference, true) ?? original;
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
  return result + prose(text, plainStart, text.length, formatPath);
}

export function linkFiles(markdown: string, cwd: string, mounts: Mount[], hyperlink: LinkTui["hyperlink"]): string {
  if (!mounts.length) return markdown;
  const formatPath: FormatPath = (reference, code) => {
    const uri = fileUri(reference, cwd, mounts, code);
    if (!uri) return;
    const link = hyperlink(reference, uri);
    if (link === reference) return;
    let longest = 0;
    for (const run of reference.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
    const delimiter = "`".repeat(longest + 1);
    // Pi's Markdown link resolver does not recognize mux15-open:. Keep OSC 8 inside the code span.
    return `${delimiter}${link}${delimiter}`;
  };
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
      result += inline(pending, formatPath) + line;
      pending = "";
      if (!fence && marker) fence = marker;
      else if (fence && marker && marker[0] === fence[0] && marker.length >= fence.length && /^\s*$/.test(unquoted.slice(unquoted.indexOf(marker) + marker.length))) fence = undefined;
    } else {
      pending += line;
    }
  }
  return result + inline(pending, formatPath);
}

export function registerFileLinks(pi: ExtensionAPI, { getCapabilities, hyperlink }: LinkTui) {
  const mounts = decodeMounts(process.env.PI_FILE_LINK_MOUNTS);
  let cwd = process.cwd();
  pi.on("session_start", (_event, ctx) => { cwd = ctx.cwd; });
  pi.registerMarkdownTransformer((markdown) => getCapabilities().hyperlinks ? linkFiles(markdown, cwd, mounts, hyperlink) : markdown, {
    messageTypes: ["assistant"],
  });
}

export default async function (pi: ExtensionAPI) {
  registerFileLinks(pi, await import("@earendil-works/pi-tui"));
}
