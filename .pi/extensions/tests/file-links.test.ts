import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import test, { after } from "node:test";
import extension, { decodeMounts, linkFiles, translatePath } from "../file-links.ts";

const temp = mkdtempSync(join(realpathSync(tmpdir()), "pi-file-links-"));
after(() => rmSync(temp, { recursive: true, force: true }));
const workspace = join(temp, "workspace");
const outside = join(temp, "outside.ts");
const unicodePath = "src/日本語 file#?%\"'[]().ts";
for (const file of [
  "install", "README.md", "my file.ts", "123.ts", "tests/run-ci-checks.sh",
  "src/main.ts", "src/other.ts", "src/my file.ts", "src/a.ts", "src/a]b.ts",
  "src/a+b.ts", "src/a#b.ts", "src/a?b.ts", "src/a(b).ts", "src/a``b.ts", unicodePath,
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
const link = (text: string) => linkFiles(text, workspace, mounts);

test("relative paths and line numbers retain their label", () => {
  assert.equal(link("See src/main.ts:42."), "See [src/main.ts:42](<letee-open:///host/project/src/main.ts?line=42>)." );
  assert.equal(link("`README.md`"), "[`README.md`](<letee-open:///host/project/README.md>)");
  assert.equal(link("`my file.ts`"), "[`my file.ts`](<letee-open:///host/project/my%20file.ts>)");
  assert.equal(link("123.ts"), "[123.ts](<letee-open:///host/project/123.ts>)");
});

test("inline code links an extensionless file and its line anchor without linking the verb in prose", () => {
  assert.equal(link("To install, read `install` or `install:324`."),
    "To install, read [`install`](<letee-open:///host/project/install>) or [`install:324`](<letee-open:///host/project/install?line=324>).");
  assert.equal(link("tests/run-ci-checks.sh"), "[tests/run-ci-checks.sh](<letee-open:///host/project/tests/run-ci-checks.sh>)");
});

test("commands, missing files, directories and unmapped files stay plain", () => {
  for (const original of [
    "`bash tests/run-ci-checks.sh`", "`profile/planned.sh`", "profile/planned.sh",
    "`./src`", `\`${outside}\``, "`../outside.ts`", "`outside-link.ts`",
  ]) assert.equal(link(original), original);
});

test("parent segments are resolved after following symlinks", () => {
  assert.equal(link("`alias/../main.ts:42`"), "[`alias/../main.ts:42`](<letee-open:///host/project/src/main.ts?line=42>)");
});

test("inline paths support spaces, Unicode, and URI metacharacters", () => {
  const path = unicodePath;
  const result = link(`\`${path}:3\``);
  assert.ok(result.startsWith(`[\`${path}:3\`]`));
  const uri = result.match(/<([^>]+)>/)![1];
  const url = new URL(uri);
  assert.equal(decodeURIComponent(url.pathname), `/host/project/${path}`);
  assert.equal(url.searchParams.get("line"), "3");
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
  assert.equal(link('See "src/my file.ts:3".'), 'See "[src/my file.ts:3](<letee-open:///host/project/src/my%20file.ts?line=3>)".');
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
  assert.match(link("1. ```ts\n   src/main.ts\n   ```\nsrc/other.ts"), /\[src\/other.ts\]/);
});

test("quoted bracket labels and prose metacharacters keep the correct target", () => {
  assert.equal(link('"src/a]b.ts"'), '"[src/a\\]b.ts](<letee-open:///host/project/src/a%5Db.ts>)"');
  for (const path of ["src/a+b.ts", "src/a#b.ts", "src/a?b.ts", "src/a(b).ts"]) {
    const uri = link(path).match(/<([^>]+)>/)![1];
    assert.equal(decodeURIComponent(new URL(uri).pathname), `/host/project/${path}`);
  }
});

test("Markdown delimiters, reference continuations and exact code runs survive", () => {
  assert.equal(link("src/main.ts: implementation"), "[src/main.ts](<letee-open:///host/project/src/main.ts>): implementation");
  assert.equal(link("|src/main.ts|"), "|[src/main.ts](<letee-open:///host/project/src/main.ts>)|");
  for (const original of [
    "[ref]:\n  src/a.ts\n\n[ref]",
    '\"[src/main.ts]\"\n\n[src/main.ts]: https://example.com',
    "- > ~~~\n  > src/main.ts\n  > ~~~",
  ]) assert.equal(link(original), original);
  assert.equal(link("`src/a``b.ts`"), "[``` src/a``b.ts ```](<letee-open:///host/project/src/a%60%60b.ts>)");
  assert.equal(link("` src/main.ts `"), "[` src/main.ts `](<letee-open:///host/project/src/main.ts>)");
  assert.equal(link("src/a*b.ts"), "src/a*b.ts");
});

test("prose punctuation and non-path code are preserved", () => {
  assert.equal(link("Run `npm test`, version 1.2, https://example.com."), "Run `npm test`, version 1.2, https://example.com.");
  assert.equal(link("(src/main.ts), then ../outside.ts."), "([src/main.ts](<letee-open:///host/project/src/main.ts>)), then ../outside.ts.");
});

test("registers only assistant display transformer and uses session cwd", () => {
  let transformer: (text: string) => string;
  const handlers: Record<string, Function> = {};
  const original = process.env.PI_FILE_LINK_MOUNTS;
  process.env.PI_FILE_LINK_MOUNTS = Buffer.from(`/host/project\0${workspace}\0`).toString("base64");
  try {
    extension({
      on(name: string, handler: Function) { handlers[name] = handler; },
      registerMarkdownTransformer(fn: typeof transformer, options: unknown) {
        transformer = fn;
        assert.deepEqual(options, { messageTypes: ["assistant"] });
      },
    } as any);
    handlers.session_start({}, { cwd: join(workspace, "src") });
    assert.match(transformer!("`main.ts`"), /project\/src\/main.ts/);
  } finally {
    if (original === undefined) delete process.env.PI_FILE_LINK_MOUNTS;
    else process.env.PI_FILE_LINK_MOUNTS = original;
  }
});
