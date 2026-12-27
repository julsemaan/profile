import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { SessionSelectorComponent, type SessionInfo } from "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/index.js";
import { KeybindingsManager } from "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";
import { createEventBus } from "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/core/event-bus.js";
import { createExtensionRuntime, loadExtensions } from "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/index.js";
import { initTheme } from "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";

const require = createRequire("/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/package.json");
const { setKeybindings, stripTerminalSequences, visibleWidth } = await import(require.resolve("@earendil-works/pi-tui"));
const keybindings = new KeybindingsManager({});
setKeybindings(keybindings);
initTheme("dark");

const toggle = "\x1ba";
const down = "\x1b[B";
const esc = "\x1b";
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function session(id: string, age: number, name?: string, parent?: SessionInfo): SessionInfo {
  const date = new Date(Date.now() - age * 60_000);
  return {
    id, name, path: `/resume-filter-test/${id}.jsonl`, cwd: "/resume-filter-test",
    parentSessionPath: parent?.path, created: date, modified: date,
    messageCount: 2, firstMessage: id, allMessagesText: id,
  };
}

const parent = session("parent", 7, "Parent session");
const worker = session("worker", 1, "worker#abc12345", parent);
const scout = session("scout", 2, "scout#ABC12345", parent);
const fork = session("fork", 5, "Ordinary fork", parent);
const unnamed = session("Unnamed fork", 6, undefined, parent);
const root = session("root", 3, "Root#abc12345");
const renamed = session("renamed", 4, "Renamed child", parent);
const current = [parent, worker, fork, unnamed, root, renamed];

const lines = (picker: SessionSelectorComponent, width = 100): string[] => picker.render(width).map(stripTerminalSequences);
const screen = (picker: SessionSelectorComponent) => lines(picker).join("\n");
const selectedPath = (picker: SessionSelectorComponent) => picker.getSessionList().getSelectedSessionPath();

test("Pi's /resume picker filters subagents without replacing native picker behavior", async (t) => {
  const load = async () => {
    const result = await loadExtensions([".pi/extensions/resume-filter.ts"], process.cwd(), createEventBus(), createExtensionRuntime());
    assert.deepEqual(result.errors, []);
    assert.equal(result.extensions.length, 1);
    return result.extensions[0];
  };
  const emit = async (extension: Awaited<ReturnType<typeof load>>, type: "session_start" | "session_shutdown", mode = "tui") => {
    for (const handler of extension.handlers.get(type) ?? []) await handler({ type }, { mode });
  };
  const open = (loader: ConstructorParameters<typeof SessionSelectorComponent>[0] = async () => current,
    allLoader = loader, onSelect: (path: string) => void = () => {},
    renameSession?: (path: string, name?: string) => Promise<void>, requestRender = () => {},
  ) => new SessionSelectorComponent(loader, allLoader, onSelect, () => {}, () => {}, requestRender, { keybindings, renameSession });

  const proto = SessionSelectorComponent.prototype as unknown as { loadScope: unknown };
  const originalLoadScope = proto.loadScope;
  const extension = await load();
  t.after(() => emit(extension, "session_shutdown"));
  await emit(extension, "session_start");

  await t.test("default, toggle, selection, search, sort and named-only filtering", async () => {
    let accepted: string | undefined;
    let renders = 0;
    const picker = open(undefined, undefined, path => { accepted = path; }, undefined, () => { renders++; });
    await flush();
    assert.match(screen(picker), /Alt\+A: Show subagents \(1\)/);
    assert.doesNotMatch(screen(picker), /worker#abc12345/);
    for (const name of ["Parent session", "Ordinary fork", "Unnamed fork", "Root#abc12345", "Renamed child"]) {
      assert.ok(screen(picker).includes(name), name);
    }
    assert.equal(selectedPath(picker), root.path);

    const before = renders;
    picker.handleInput(toggle);
    assert.ok(renders > before);
    assert.match(screen(picker), /Alt\+A: Hide subagents \(1\)/);
    assert.match(screen(picker), /[├└]─ worker#abc12345/);
    assert.equal(selectedPath(picker), root.path, "keep the selected row even when adding a newer thread above it");
    assert.ok(picker.render(24).every(line => visibleWidth(line) <= 24));
    assert.match(screen(picker), /Ctrl\+S.*sort/i);

    picker.handleInput("\x13"); // Ctrl+S
    assert.match(screen(picker), /Sort: Recent/);
    picker.handleInput("\x0e"); // Ctrl+N
    assert.match(screen(picker), /Name: Named/);
    assert.doesNotMatch(screen(picker), /Unnamed fork/);
    picker.handleInput("w");
    assert.match(screen(picker), /worker#abc12345/);
    picker.handleInput(toggle);
    assert.doesNotMatch(screen(picker), /worker#abc12345/);
    assert.match(screen(picker), /^> w *$/m);
    assert.match(screen(picker), /Name: Named.*Sort: Recent/);
    picker.handleInput(down); // The query has no visible rows until subagents are enabled.
    picker.handleInput(toggle);
    picker.handleInput("\r");
    assert.equal(accepted, worker.path);
  });

  await t.test("progressive loading and cached scope switches preserve the toggle and scope counts", async () => {
    let allLoads = 0;
    let progress!: NonNullable<Parameters<ConstructorParameters<typeof SessionSelectorComponent>[0]>[0]>;
    let finish!: (sessions: SessionInfo[]) => void;
    const picker = open(undefined, onProgress => {
      allLoads++;
      progress = onProgress!;
      return new Promise(resolve => { finish = resolve; });
    });
    await flush();
    picker.handleInput("\x1b[A"); // Mark the first row as selected before switching scope.
    assert.equal(selectedPath(picker), root.path);
    picker.handleInput(toggle);
    picker.handleInput("\t");
    assert.match(screen(picker), /Hide subagents \(0\)/);
    progress(2, 4, [parent, worker]);
    assert.match(screen(picker), /Hide subagents \(1\)/);
    assert.match(screen(picker), /worker#abc12345/);
    picker.handleInput(toggle);
    picker.handleInput(toggle);
    progress(3, 4, [parent, worker, root]);
    assert.equal(selectedPath(picker), root.path, "a genuinely unloaded target survives toggles");
    picker.handleInput("\x1b[A");
    assert.equal(selectedPath(picker), worker.path);
    picker.handleInput(toggle);
    assert.doesNotMatch(screen(picker), /worker#abc12345/);
    picker.handleInput(toggle);
    assert.equal(selectedPath(picker), parent.path, "a deliberately hidden row is not pending");
    picker.handleInput(toggle);
    progress(4, 4, [parent, worker, scout, root]);
    assert.match(screen(picker), /Show subagents \(2\)/);
    assert.doesNotMatch(screen(picker), /(?:scout|worker)#/);

    picker.handleInput("\t");
    assert.match(screen(picker), /Show subagents \(1\)/);
    finish([parent, worker, scout, root]);
    await flush();
    picker.handleInput(toggle);
    picker.handleInput("\t");
    assert.match(screen(picker), /Hide subagents \(2\)/);
    assert.match(screen(picker), /scout#ABC12345/);
    assert.equal(allLoads, 1, "returning to all folders uses Pi's cached results");
  });

  await t.test("rename and delete confirmation own their keys; rename reload updates classification", async () => {
    let sessions = [parent, worker];
    const picker = open(async () => sessions, undefined, undefined, async (path, name) => {
      assert.equal(path, worker.path);
      sessions = [parent, { ...worker, name }];
    });
    await flush();
    picker.handleInput(toggle);
    picker.handleInput(down);
    assert.equal(selectedPath(picker), worker.path);
    picker.handleInput("\x04"); // Ctrl+D
    picker.handleInput(toggle);
    assert.match(screen(picker), /Delete session\?/);
    assert.doesNotMatch(screen(picker), /Alt\+A:/);
    picker.handleInput(esc);
    assert.match(screen(picker), /Hide subagents \(1\)/);

    picker.handleInput("\x12"); // Ctrl+R
    picker.handleInput(toggle);
    assert.match(screen(picker), /Rename Session/);
    assert.doesNotMatch(screen(picker), /Alt\+A:/);
    picker.handleInput(esc);
    assert.match(screen(picker), /Hide subagents \(1\)/);
    picker.handleInput("\x12");
    picker.handleInput("\x15"); // Ctrl+U clears the rename field
    picker.handleInput("Renamed worker");
    picker.handleInput("\r");
    await flush();
    assert.match(screen(picker), /Hide subagents \(0\)/);
    picker.handleInput(toggle);
    assert.match(screen(picker), /Renamed worker/);
  });

  await t.test("new pickers reset, shutdown restores, and reload does not stack wrappers", async () => {
    const fresh = open();
    await flush();
    assert.match(screen(fresh), /Show subagents \(1\)/);
    await emit(extension, "session_shutdown");
    assert.equal(proto.loadScope, originalLoadScope);
    assert.doesNotMatch(screen(fresh), /Alt\+A:/);
    const native = open();
    await flush();
    assert.doesNotMatch(screen(native), /Alt\+A:/);
    assert.match(screen(native), /worker#abc12345/);
    await emit(extension, "session_start", "print");
    assert.equal(proto.loadScope, originalLoadScope);

    const reloaded = await load();
    try {
      await emit(reloaded, "session_start");
      const picker = open();
      await flush();
      assert.equal(lines(picker).filter(line => line.includes("Alt+A:")).length, 1);
      picker.handleInput(toggle);
      assert.match(screen(picker), /Hide subagents \(1\)/);
      assert.match(screen(picker), /worker#abc12345/);
    } finally {
      await emit(reloaded, "session_shutdown");
    }
    assert.equal(proto.loadScope, originalLoadScope);
  });
});
