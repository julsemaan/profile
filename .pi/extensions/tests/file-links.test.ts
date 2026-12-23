import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import test, { after } from "node:test";
import { decodeMounts, linkFiles, registerFileLinks, translatePath } from "../file-links.ts";

const temp = mkdtempSync(join(realpathSync(tmpdir()), "pi-file-links-"));
after(() => rmSync(temp, { recursive: true, force: true }));
const workspace = join(temp, "workspace");
const outside = join(temp, "outside.ts");
const unicodePath = "src/日本語 file#?%\"'[]().ts";
for (const file of [
  "install", "README.md", "my file.ts", "123.ts", "tests/run-ci-checks.sh",
  "src/main.ts", "src/other.ts", "src/my file.ts", "src/a.ts", "src/a]b.ts",
  "src/a+b.ts", "src/a#b.ts", "src/a?b.ts", "src/a(b).ts", "src/a``b.ts", unicodePath,
  "src/a\x1bb.ts", "src/a\x7fb.ts", "src/a\x9db.ts",
]) {
  const path = join(workspace, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
}
writeFileSync(outside, "");
symlinkSync(outside, join(workspace, "outside-link.ts"));
mkdirSync(join(workspace, "src/nested"));
symlinkSync("src/nested", join(workspace, "alias"));
const mounts = [{ host: "/host/project", container: workspace }];
const hyperlink = (label: string, uri: string) => `\x1b]8;;${uri}\x1b\\${label}\x1b]8;;\x1b\\`;
const link = (text: string) => linkFiles(text, workspace, mounts, hyperlink);
const linked = (label: string, target: string, ticks = "`") =>
  `${ticks}${hyperlink(label, `letee-open:///host/project/${target}`)}${ticks}`;

test("relative paths and line numbers retain their label", () => {
  assert.equal(link("See src/main.ts:42."), `See ${linked("src/main.ts:42", "src/main.ts?line=42")}.`);
  assert.equal(link("`README.md`"), linked("README.md", "README.md"));
  assert.equal(link("`my file.ts`"), linked("my file.ts", "my%20file.ts"));
  assert.equal(link("123.ts"), linked("123.ts", "123.ts"));
});

test("inline code links an extensionless file and its line anchor without linking the verb in prose", () => {
  assert.equal(link("To install, read `install` or `install:324`."),
    `To install, read ${linked("install", "install")} or ${linked("install:324", "install?line=324")}.`);
  assert.equal(link("tests/run-ci-checks.sh"), linked("tests/run-ci-checks.sh", "tests/run-ci-checks.sh"));
});

test("commands, missing files, directories and unmapped files stay plain", () => {
  for (const original of [
    "`bash tests/run-ci-checks.sh`", "`profile/planned.sh`", "profile/planned.sh",
    "`./src`", `\`${outside}\``, "`../outside.ts`", "`outside-link.ts`",
  ]) assert.equal(link(original), original);
});

test("parent segments are resolved after following symlinks", () => {
  assert.equal(link("`alias/../main.ts:42`"), linked("alias/../main.ts:42", "src/main.ts?line=42"));
});

test("inline paths support spaces, Unicode, and URI metacharacters", () => {
  assert.equal(link(`\`${unicodePath}:3\``), linked(`${unicodePath}:3`,
    "src/%E6%97%A5%E6%9C%AC%E8%AA%9E%20file%23%3F%25%22%27%5B%5D%28%29.ts?line=3"));
});

test("mount decoding and most-specific directory-boundary matching", () => {
  const encoded = Buffer.from("/host\0/workspace\0/other space\0/workspace/nested\0").toString("base64");
  const decoded = decodeMounts(encoded);
  assert.equal(translatePath("/workspace/nested/a.ts", decoded), "/other space/a.ts");
  assert.equal(translatePath("/workspace2/a.ts", decoded), undefined);
  assert.equal(translatePath("/container-only/a.ts", decoded), undefined);
  assert.equal(translatePath("/a.ts", [{ host: "/host", container: "/" }]), "/host/a.ts");
  const trailing = decodeMounts(Buffer.from("/host/\0/workspace/\0").toString("base64"));
  assert.equal(translatePath("/workspace/a.ts", trailing), "/host/a.ts");
  assert.deepEqual(decodeMounts("not valid"), []);
  assert.deepEqual(decodeMounts(Buffer.from("/odd\0").toString("base64")), []);
  assert.equal(link("`/container-only/a.ts`"), "`/container-only/a.ts`");
});

test("existing Markdown links, reference links, URLs and fenced code stay unchanged", () => {
  const protectedText = [
    "[src/main.ts](https://example.com/a_(b)) ![src/img.png](img.png)",
    "[src/main.ts](<letee-open:///host/project/src/main.ts?line=42>)",
    "[label](<file)src/main.ts> \"title\")",
    '[label](target "title) src/main.ts")',
    "[src/main.ts][ref] and [src/main.ts]",
    "[ref]: https://example.com/src/main.ts",
    "https://example.com/src/main.ts <https://example.com/a.ts>",
    "www.example.com/src/main.ts user@example.com",
    "https://example.com/'src/main.ts'",
    "```ts", "src/main.ts", "```",
    "~~~", "`src/main.ts`", "~~~",
    "    src/main.ts",
  ].join("\n");
  assert.equal(link(protectedText), protectedText);
});

test("quoted prose paths with spaces and nested fences retain their text", () => {
  assert.equal(link('See "src/my file.ts:3".'), `See "${linked("src/my file.ts:3", "src/my%20file.ts?line=3")}".`);
  const quotedFence = "> ```ts\n> src/main.ts\n> ```\n- ~~~\n  src/main.ts\n  ~~~\n";
  assert.equal(link(quotedFence), quotedFence);
});

test("streaming updates, repeated renders and open code fences are safe", () => {
  assert.equal(link("```\nsrc/main.ts"), "```\nsrc/main.ts");
  assert.equal(link("`src/main.ts"), "`src/main.ts");
  const complete = link("`src/main.ts` and src/other.ts");
  assert.equal(link(complete), complete);
  const quoted = link('"src/my file.ts:3"');
  assert.equal(link(quoted), quoted);
  assert.equal(link('"[web](https://example.com)"'), '"[web](https://example.com)"');
  assert.match(complete, /letee-open:/);
});

test("multiline links, code spans and nested code blocks are untouched", () => {
  for (const original of [
    "[file\nsrc/main.ts](https://example.com)",
    "`file\nsrc/main.ts`",
    "1. ```ts\n   src/main.ts\n   ```\n",
    ">     src/main.ts\n",
  ]) assert.equal(link(original), original);
  const fence = "1. ```ts\n   src/main.ts\n   ```\n";
  assert.equal(link(`${fence}src/other.ts`), `${fence}${linked("src/other.ts", "src/other.ts")}`);
});

test("quoted bracket labels and prose metacharacters keep the correct target", () => {
  assert.equal(link('"src/a]b.ts"'), `"${linked("src/a]b.ts", "src/a%5Db.ts")}"`);
  for (const [path, encoded] of [
    ["src/a+b.ts", "src/a%2Bb.ts"], ["src/a#b.ts", "src/a%23b.ts"],
    ["src/a?b.ts", "src/a%3Fb.ts"], ["src/a(b).ts", "src/a%28b%29.ts"],
  ]) assert.equal(link(path), linked(path, encoded));
});

test("Markdown delimiters, reference continuations and exact code runs survive", () => {
  assert.equal(link("src/main.ts: implementation"), `${linked("src/main.ts", "src/main.ts")}: implementation`);
  assert.equal(link("|src/main.ts|"), `|${linked("src/main.ts", "src/main.ts")}|`);
  for (const original of [
    "[ref]:\n  src/a.ts\n\n[ref]",
    '\"[src/main.ts]\"\n\n[src/main.ts]: https://example.com',
    "- > ~~~\n  > src/main.ts\n  > ~~~",
  ]) assert.equal(link(original), original);
  assert.equal(link("`src/a``b.ts`"), linked("src/a``b.ts", "src/a%60%60b.ts", "```"));
  assert.equal(link("` src/main.ts `"), linked("src/main.ts", "src/main.ts"));
  assert.equal(link("src/a*b.ts"), "src/a*b.ts");
});

test("prose punctuation and non-path code are preserved", () => {
  assert.equal(link("Run `npm test`, version 1.2, https://example.com."), "Run `npm test`, version 1.2, https://example.com.");
  assert.equal(link("(src/main.ts), then ../outside.ts."), `(${linked("src/main.ts", "src/main.ts")}), then ../outside.ts.`);
});

test("prose paths adjacent to inline code do not merge backtick delimiters", () => {
  for (const original of ["README.md`note`", "`note`README.md"]) assert.equal(link(original), original);
});

test("leaves source Markdown alone if the TUI declines to link", () => {
  const original = "` src/main.ts `";
  assert.equal(linkFiles(original, workspace, mounts, (label) => label), original);
});

test("paths containing terminal control characters stay unchanged", () => {
  for (const path of ["src/a\x1bb.ts", "src/a\x7fb.ts", "src/a\x9db.ts"]) {
    for (const original of [path, `"${path}"`, `\`${path}\``]) assert.equal(link(original), original);
  }
});

test("registers only assistant display transformer and uses session cwd and current hyperlink capability", () => {
  let transformer: (text: string) => string;
  let hyperlinks = false;
  const handlers: Record<string, Function> = {};
  const original = process.env.PI_FILE_LINK_MOUNTS;
  process.env.PI_FILE_LINK_MOUNTS = Buffer.from(`/host/project\0${workspace}\0`).toString("base64");
  try {
    registerFileLinks({
      on(name: string, handler: Function) { handlers[name] = handler; },
      registerMarkdownTransformer(fn: typeof transformer, options: unknown) {
        transformer = fn;
        assert.deepEqual(options, { messageTypes: ["assistant"] });
      },
    } as any, { hyperlink, getCapabilities: () => ({ hyperlinks }) });
    handlers.session_start({}, { cwd: join(workspace, "src") });
    const original = "`main.ts`";
    assert.equal(transformer!(original), original);
    hyperlinks = true;
    assert.equal(transformer!(original), linked("main.ts", "src/main.ts"));
  } finally {
    if (original === undefined) delete process.env.PI_FILE_LINK_MOUNTS;
    else process.env.PI_FILE_LINK_MOUNTS = original;
  }
});
