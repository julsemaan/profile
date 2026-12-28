import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExtensionRuntime, loadExtensions } from "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/index.js";
import { createEventBus } from "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/core/event-bus.js";

it("retains required extension exclusions for repository agents", () => {
 for (const agent of readdirSync(".pi/agents").filter(file => file.endsWith(".md"))) {
  const content = readFileSync(join(".pi/agents", agent), "utf8");
  const exclusions = content.match(/^exclude_extensions: (.+)$/m)![1].split(",").map(name => name.trim());
  for (const extension of ["build-plan-mode", "mux15-pi"]) {
   assert.ok(exclusions.includes(extension), `${agent} must exclude ${extension}`);
  }
 }
});

it("uses shell access for forge agents and retains Playwright MCP permissions", () => {
 for (const agent of ["pr-feedback-analyzer", "pr-feedback-worker"]) {
  const content = readFileSync(`.pi/agents/${agent}.md`, "utf8");
  const tools = content.match(/^tools: (.+)$/m)![1].split(", ");
  assert.ok(tools.includes("bash"), agent);
  assert.ok(tools.includes("ext:todo/todo"), agent);
  assert.ok(!tools.some(t => /mcp|mcpScript/.test(t)), agent);
 }
 const browserTools = readFileSync(".pi/agents/web-performance-auditor.md", "utf8").match(/^tools: (.+)$/m)![1].split(", ");
 assert.ok(browserTools.includes("mcp__playwright__*"));
 assert.ok(browserTools.includes("ext:pi-mcp-adapter/mcp"));
 const analyzer = readFileSync(".pi/agents/pr-feedback-analyzer.md", "utf8");
 assert.match(analyzer, /read-only/i);
 assert.doesNotMatch(analyzer.match(/^tools: (.+)$/m)![1], /\b(write|edit)\b/);
 const reviewer = readFileSync(".pi/agents/pr-feedback-reviewer.md", "utf8");
 assert.equal(reviewer.match(/^tools: (.+)$/m)![1], "read, grep, find, ls, ext:todo/todo");
});

it("preserves OpenCode v2 discovery instead of legacy Bitbucket payloads", () => {
 for (const file of [
  ".opencode/agent/bitbucket-pr-review.md",
  ".opencode/agent/update-bitbucket-pipe-pr.md",
 ]) {
  const content = readFileSync(file, "utf8");
  assert.doesNotMatch(content, /bitbucket_bitbucketPullRequest|bitbucket_bitbucketRepoContent|Corrected Content Retry/, file);
  assert.match(content, /discover/, file);
  assert.match(content, /schema/i, file);
  if (file.endsWith("pr-feedback-worker.md") || file.endsWith("bitbucket-pr-review.md")) {
   assert.ok(content.includes("`Written by Julien's agent`"), file);
  }
 }
});

it("keeps CLI feedback routing and complete-lookup safety instructions", () => {
 const analyzer = readFileSync(".pi/agents/pr-feedback-analyzer.md", "utf8");
 const worker = readFileSync(".pi/agents/pr-feedback-worker.md", "utf8");
 const github = readFileSync(".pi/skills/github-open-pr/SKILL.md", "utf8");
 const bitbucket = readFileSync(".pi/skills/bitbucket-open-pr/SKILL.md", "utf8");
 const feedback = readFileSync(".pi/skills/pr-feedback/SKILL.md", "utf8");
 for (const content of [analyzer, worker]) assert.match(content, /rootCommentId/);
 assert.match(worker, /Written by Julien's agent/);
 assert.match(analyzer, /pageInfo/);
 assert.match(analyzer, /endCursor/);
 assert.match(analyzer, /comments/);
 assert.match(worker, /comments\/.*replies/);
 assert.match(worker, /--parent/);
 assert.match(github, /--paginate/);
 assert.match(github, /head\.ref/);
 assert.match(github, /head\.repo\.full_name/);
 assert.match(github, /gh pr create --repo.*--base.*--head/);
 assert.match(bitbucket, /--limit 0 --state OPEN --json/);
 for (const content of [github, bitbucket]) {
  assert.match(content, /Push exactly once/);
  assert.match(content, /uncertain/);
  assert.match(content, /duplicate lookup/i);
 }
 assert.match(feedback, /forge.*outside.*step 0/i);
});

it("resolves only fully addressed PR threads with confirmed replies", () => {
 const analyzer = readFileSync(".pi/agents/pr-feedback-analyzer.md", "utf8");
 const reviewer = readFileSync(".pi/agents/pr-feedback-reviewer.md", "utf8");
 const worker = readFileSync(".pi/agents/pr-feedback-worker.md", "utf8");
 const feedback = readFileSync(".pi/skills/pr-feedback/SKILL.md", "utf8");
 const openCode = JSON.parse(readFileSync(".opencode/opencode.json", "utf8")).command["pr-feedback"].template;
 for (const content of [worker, openCode]) {
  assert.match(content, /resolveReviewThread[^\n]*\$threadId/);
  assert.ok(content.includes('bkt pr comments resolve "$prId" "$rootCommentId"'));
 }
 assert.match(analyzer, /`rootCommentId`.*top-level.*ancestry/);
 assert.match(analyzer, /Exclude already-resolved threads/);
 assert.match(reviewer, /`Disposition: addressed`.*fully answers/);
 assert.match(worker, /must not edit files, create commits, push, or post another reply/);
 assert.match(worker, /expected thread ID and `isResolved: true`/);
 assert.match(worker, /already-resolved verified thread.*no-op/);
 assert.match(worker, /compare the live comment IDs and revisions with `routing.threadRevisions`/);
 assert.match(worker, /Attempt the resolution write at most once/);
 assert.match(feedback, /### 5\. Push once[\s\S]*### 6\. Resolve addressed threads[\s\S]*`Mode: resolve-only`/);
 for (const content of [feedback, openCode]) {
  assert.match(content, /confirmed reply/);
  assert.match(content, /fix.*successful push/);
  assert.match(content, /fully answered.*no push/i);
  assert.match(content, /clarifications, declines, blocked or failed items/i);
  assert.match(content, /new unanswered feedback/);
  assert.match(content, /Resolved.*yes.*no.*n\/a.*failed.*unknown/);
 }
});

it("advertises live native Agent routing with explicit thinking and project precedence without tool interception", async () => {
 const root = mkdtempSync(join(tmpdir(), "subagent-profiles-"));
 const previous = process.env.PI_CODING_AGENT_DIR;
 process.env.PI_CODING_AGENT_DIR = join(root, "global");
 try {
  const cwd = join(root, "project");
  for (const dir of [join(root, "global", "agents"), join(cwd, ".agents", "agents"), join(cwd, ".pi", "agents")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, "global", "agents", "worker.md"), "---\nname: worker\ndescription: global\nprofile_model: custom/large\n---\n");
  writeFileSync(join(cwd, ".pi", "agents", "worker.md"), "---\nname: worker\ndescription: project\nprofile_model: custom/medium\nthinking: off\n---\n");
  writeFileSync(join(root, "global", "agents", "global-only.md"), "---\nname: global-only\ndescription: personal agent\nprofile_model: custom/large\n---\n");
  writeFileSync(join(cwd, ".pi", "agents", "helper.md"), "---\nname: helper\ndescription: helper\nprofile_model: custom/large\n---\n");
  writeFileSync(join(cwd, ".pi", "agents", "native.md"), "---\nname: native\ndescription: native defaults\n---\n");
  writeFileSync(join(cwd, ".agents", "agents", "worker.md"), "---\nname: worker\ndescription: workspace\n---\n");
  writeFileSync(join(root, "global", "agents", "shared.md"), "---\ndescription: global shared\n---\n");
  writeFileSync(join(cwd, ".agents", "agents", "shared.md"), "---\ndescription: workspace shared\n---\n");
  writeFileSync(join(cwd, ".agents", "agents", "global-only.md"), "---\nenabled: false\n---\n");
  writeFileSync(join(cwd, ".agents", "agents", "hidden.md"), "---\ndescription: hidden workspace\n---\n");
  writeFileSync(join(cwd, ".pi", "agents", "hidden.md"), "---\nenabled: false\n---\n");
  const bus = createEventBus();
  const loaded = await loadExtensions([".pi/extensions/subagent-profiles.ts"], process.cwd(), bus, createExtensionRuntime());
  assert.deepEqual(loaded.errors, []);
  const extension = loaded.extensions[0];
  assert.equal(extension.tools.size, 0);
  const prompt = extension.handlers.get("before_agent_start")![0];
  assert.equal(extension.handlers.has("tool_call"), false);
  const inherited = { systemPrompt: "BASE", systemPromptOptions: { sections: { subagents: "worker: inherited model: provider/parent", unrelated: "keep" } } };
  await prompt(inherited, { cwd });
  assert.equal(inherited.systemPromptOptions.sections.subagents, "worker: inherited model: provider/parent");
  bus.emit("build-plan:model-config", {});
  await prompt(inherited, { cwd });
  assert.equal(inherited.systemPromptOptions.sections.subagents, "worker: inherited model: provider/parent");
  assert.equal(inherited.systemPromptOptions.sections.unrelated, "keep");
  bus.emit("build-plan:model-config", { "custom/medium": { model: "provider/medium", thinkingLevel: "high" }, "custom/large": { model: "provider/large", thinkingLevel: "low" } });
  const event = { systemPrompt: "BASE", systemPromptOptions: { sections: { unrelated: "keep" } as Record<string, string> } };
  await prompt(event, { cwd });
  assert.equal(event.systemPrompt, "BASE");
  assert.equal(event.systemPromptOptions.sections.unrelated, "keep");
  assert.match(event.systemPromptOptions.sections.subagents, /worker.*project/);
  assert.doesNotMatch(event.systemPromptOptions.sections.subagents, /worker: global/);
  assert.doesNotMatch(event.systemPromptOptions.sections.subagents, /global-only:|hidden:|worker: workspace/);
  assert.match(event.systemPromptOptions.sections.subagents, /^- shared: workspace shared$/m);
  assert.match(event.systemPromptOptions.sections.subagents, /Pass the advertised model and thinking/);
  assert.match(event.systemPromptOptions.sections.subagents, /worker: project.*model: provider\/medium, thinking: off/);
  assert.match(event.systemPromptOptions.sections.subagents, /^- native: native defaults$/m);
  assert.match(event.systemPromptOptions.sections.subagents, /Never pass custom\/\* aliases as model IDs/);
  assert.match(event.systemPromptOptions.sections.subagents, /Resume existing agents without changing their model or thinking/);
  assert.match(event.systemPromptOptions.sections.subagents, /helper: helper.*model: provider\/large, thinking: low/);
  bus.emit("build-plan:model-config", { "custom/large": { model: "provider/new", thinkingLevel: "high" } });
  await prompt(event, { cwd });
  assert.match(event.systemPromptOptions.sections.subagents, /helper: helper.*model: provider\/new, thinking: high/);
  assert.doesNotMatch(event.systemPromptOptions.sections.subagents, /global-only:/);
  assert.match(event.systemPromptOptions.sections.subagents, /worker: project.*unresolved/);
  assert.doesNotMatch(event.systemPromptOptions.sections.subagents, /provider\/medium|provider\/large/);
  assert.match(event.systemPromptOptions.sections.subagents, /Do not call agents with unresolved/);
  assert.equal(event.systemPrompt, "BASE");
  assert.equal(event.systemPromptOptions.sections.unrelated, "keep");
  const resolved = event.systemPromptOptions.sections.subagents;
  bus.emit("build-plan:model-config", { "custom/large": { model: 12 } });
  await prompt(event, { cwd });
  assert.equal(event.systemPromptOptions.sections.subagents, resolved);
  bus.emit("build-plan:model-config", { "custom/large": { model: "provider/new" } });
  rmSync(join(root, "global", "agents"), { recursive: true });
  rmSync(join(cwd, ".agents", "agents"), { recursive: true });
  rmSync(join(cwd, ".pi", "agents"), { recursive: true });
  await prompt(event, { cwd });
  assert.equal(event.systemPromptOptions.sections.subagents, undefined);
  assert.equal(event.systemPromptOptions.sections.unrelated, "keep");
 } finally {
  if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
  rmSync(root, { recursive: true, force: true });
 }
});
