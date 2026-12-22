import { test } from "node:test";
import assert from "node:assert/strict";
import goal from "../goal.ts";

function harness(t: any, entries: any[] = [], { hasUI = true, signal }: { hasUI?: boolean; signal?: AbortSignal } = {}) {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-01-01T00:00:00Z") });
	const hooks = new Map<string, Function>();
	const messages: any[] = [];
	const followUpAt: number[] = [];
	const notifications: string[] = [];
	let command: Function;
	let idle = true;
	let changes = 0;
	let aborts = 0;
	const ctx = {
		hasUI,
		signal,
		abort() { aborts++; },
		isIdle: () => idle,
		sessionManager: { getBranch: () => entries },
		ui: { setStatus() {}, notify(text: string) { notifications.push(text); }, theme: { fg: (_: string, text: string) => text } },
	};
	goal({
		on(name: string, fn: Function) { hooks.set(name, fn); },
		registerCommand(_name: string, spec: any) { command = spec.handler; },
		appendEntry(customType: string, data: any) { entries.push({ type: "custom", customType, data }); },
		events: { emit(name: string) {
			if (name === "goal:changed") changes++;
			if (name === "goal:follow-up") followUpAt.push(messages.length);
		} },
		sendUserMessage(text: string, options: any) { messages.push({ text, options }); },
		setSessionName() {},
	} as any);
	return {
		entries, messages, notifications, followUpAt,
		get state() { return entries.at(-1)?.data; },
		get changes() { return changes; },
		get aborts() { return aborts; },
		set idle(value: boolean) { idle = value; },
		command: (args: string) => command(args, ctx),
		hook: async (name: string, event: any = {}) => hooks.get(name)?.(event, ctx),
		async start() { idle = false; await this.hook("agent_start"); },
		async end(text = "[GOAL:working]", stopReason = "stop") {
			idle = stopReason !== "error";
			await this.hook("agent_end", { messages: [{ role: "assistant", stopReason, content: [{ type: "text", text }] }] });
		},
	};
}

test("requires a duration without replacing the existing goal", async (t) => {
	const h = harness(t);
	await h.command("--for 30m original task");
	assert.equal(h.state.goalText, "original task");
	assert.equal(h.state.deadline, "2026-01-01T00:30:00.000Z");
	const state = h.state;
	for (const args of ["replacement", "--for 0s task", "--for -1m task", "--for 1.5h task", "--for 1d task", "--for 2m", "--for 999999999999999999999h task"]) {
		await h.command(args);
		assert.equal(h.state, state);
		assert.match(h.notifications.at(-1)!, /Usage:/);
	}
});

test("continues beyond six follow-ups until the deadline", async (t) => {
	const h = harness(t);
	await h.command("--for 30m task");
	for (let i = 0; i < 8; i++) { await h.start(); await h.end(); }
	assert.equal(h.messages.length, 9);
	assert.equal(h.state.active, true);
	t.mock.timers.tick(30 * 60 * 1000);
	assert.equal(h.state.active, false);
	assert.equal(h.state.status, "blocked");
	assert.match(h.notifications.at(-1)!, /time budget exhausted/);
});

for (const marker of ["working", "done"]) {
	test(`lets an active turn finish after expiry with ${marker}`, async (t) => {
		const h = harness(t);
		await h.command("--for 10s task");
		await h.start();
		t.mock.timers.tick(10_000);
		assert.equal(h.aborts, 0);
		assert.equal(h.messages.length, 1);
		await h.end(`[GOAL:${marker}]`);
		assert.equal(h.state.active, false);
		assert.equal(h.state.status, marker === "done" ? "done" : "blocked");
		assert.equal(h.messages.length, 1);
	});
}

for (const busy of [false, true]) {
	test(`waits cannot resume after the deadline${busy ? " after a busy retry" : ""}`, async (t) => {
		const h = harness(t);
		await h.command("--for 10s task");
		await h.start();
		await h.end(`[WAIT:ci poll=${busy ? 2 : 20}]\n[GOAL:working]`);
		assert.equal(h.messages.length, 1);
		if (busy) {
			h.idle = false;
			t.mock.timers.tick(2_000);
			assert.ok(Date.parse(h.state.resumeAt) > Date.parse(h.state.deadline));
			h.idle = true;
		}
		t.mock.timers.tick(busy ? 8_000 : 10_000);
		assert.equal(h.state.active, false);
		assert.equal(h.state.status, "blocked");
		assert.equal(h.state.waitReason, undefined);
		t.mock.timers.tick(60_000);
		assert.equal(h.messages.length, 1);
	});
}

for (const hook of ["session_start", "session_tree"]) {
	test(`${hook} restores the original absolute deadline`, async (t) => {
		const h = harness(t, [{ type: "custom", customType: "goal-state", data: {
			active: true, goalText: "restored task", status: "working", autoTurns: 8,
			deadline: "2026-01-01T00:00:30.000Z",
		} }]);
		t.mock.timers.tick(10_000);
		await h.hook(hook);
		t.mock.timers.tick(19_999);
		assert.equal(h.state.active, true);
		t.mock.timers.tick(1);
		assert.equal(h.state.active, false);
		assert.equal(h.state.status, "blocked");
		assert.equal(h.state.deadline, "2026-01-01T00:00:30.000Z");
		assert.equal(h.messages.length, 0);
	});

	test(`${hook} restores a wait without extending its resume time or deadline`, async (t) => {
		const h = harness(t, [{ type: "custom", customType: "goal-state", data: {
			active: true, goalText: "waiting task", status: "working", autoTurns: 1,
			deadline: "2026-01-01T00:00:30.000Z", waitReason: "ci", pollSeconds: 20,
			resumeAt: "2026-01-01T00:00:20.000Z",
		} }]);
		t.mock.timers.tick(10_000);
		await h.hook(hook);
		await h.hook(hook);
		t.mock.timers.tick(9_999);
		assert.equal(h.messages.length, 0);
		t.mock.timers.tick(1);
		assert.equal(h.messages.length, 1);
		assert.equal(h.messages[0].text, "waiting task");
		assert.equal(h.messages[0].options.deliverAs, "followUp");
		t.mock.timers.tick(10_000);
		assert.equal(h.state.active, false);
		assert.equal(h.messages.length, 1);
	});

	for (const deadline of [undefined, null, 123, "invalid", "2025-12-31T23:59:59.000Z", "2026-01-01T00:00:00.000Z"]) {
		test(`${hook} stops active state with deadline ${String(deadline)}`, async (t) => {
			const h = harness(t, [{ type: "custom", customType: "goal-state", data: {
				active: true, goalText: "old task", status: "working", autoTurns: 0, deadline,
				waitReason: "ci", pollSeconds: 1, resumeAt: "2026-01-01T00:00:01.000Z",
			} }]);
			await h.hook(hook);
			assert.equal(h.state.active, false);
			assert.equal(h.state.status, "blocked");
			t.mock.timers.tick(60_000);
			assert.equal(h.messages.length, 0);
		});
	}
}

for (const action of ["shutdown", "replacement", "clear", "done", "blocked"]) {
	test(`${action} cancels pending wait and deadline timers`, async (t) => {
		const h = harness(t);
		await h.command("--for 10s original task");
		await h.start();
		await h.end("[WAIT:ci poll=2]\n[GOAL:working]");
		if (action === "shutdown") await h.hook("session_shutdown");
		else await h.command(action === "replacement" ? "--for 1h replacement task" : action);
		const changes = h.changes;
		const messages = h.messages.length;
		t.mock.timers.tick(60_000);
		assert.equal(h.changes, changes);
		assert.equal(h.messages.length, messages);
		if (action === "replacement") {
			assert.equal(h.state.goalText, "replacement task");
			assert.equal(h.state.active, true);
			t.mock.timers.tick(3_540_000);
			assert.equal(h.state.active, false);
		} else if (action !== "shutdown") {
			assert.equal(h.state.active, false);
			assert.equal(h.state.status, action === "clear" ? "idle" : action);
		}
	});
}

test("expiry during manual compaction stops a waiting goal without needing agent_settled", async (t) => {
	const h = harness(t);
	await h.command("--for 10s task");
	await h.start();
	await h.end("[WAIT:ci poll=30]\n[GOAL:working]");
	h.idle = false;
	t.mock.timers.tick(10_000);
	assert.equal(h.state.active, false);
	assert.equal(h.state.waitReason, undefined);
	h.idle = true;
	t.mock.timers.tick(60_000);
	assert.equal(h.messages.length, 1);
	assert.equal(h.aborts, 0);
});

test("active prompt includes the deadline and graceful-stop instruction", async (t) => {
	const h = harness(t);
	await h.command("--for 30m task");
	const event = { systemPromptOptions: { sections: {} as Record<string, string> } };
	await h.hook("before_agent_start", event);
	assert.match(event.systemPromptOptions.sections.profile_goal, /Deadline: 2026-01-01T00:30:00.000Z/);
	assert.match(event.systemPromptOptions.sections.profile_goal, /finish the current response and its tools/);
	t.mock.timers.tick(1800000);
	await h.hook("before_agent_start", event);
	assert.equal(event.systemPromptOptions.sections.profile_goal, undefined);
});

test("inspection preserves the goal and its deadline", async (t) => {
	const h = harness(t);
	await h.command("--for 1h task");
	const state = h.state;
	const changes = h.changes;
	t.mock.timers.tick(1_000);
	await h.command("");
	assert.equal(h.state, state);
	assert.equal(h.changes, changes);
	assert.match(h.notifications.at(-1)!, /task/);
	t.mock.timers.tick(3_599_000);
	assert.equal(h.state.active, false);
});

for (const text of ["no marker", "[GOAL:done]\ntrailing text", "[GOAL:unknown]", "prefix [GOAL:working]"]) {
	test(`stops rather than continuing on malformed marker ${JSON.stringify(text)}`, async (t) => {
		const h = harness(t);
		await h.command("--for 1m task");
		await h.start();
		await h.end(text);
		assert.equal(h.state.active, false);
		assert.equal(h.state.status, "blocked");
		assert.equal(h.messages.length, 1);
	});
}

test("blocks an unrecovered provider error once Pi settles", async (t) => {
	const h = harness(t);
	await h.command("--for 1m task");
	const changes = h.changes;
	await h.start();
	await h.end("[GOAL:done]", "error");
	assert.equal(h.state.active, true);
	assert.equal(h.changes, changes);
	assert.equal(h.messages.length, 1);
	await h.hook("agent_settled");
	assert.equal(h.state.active, false);
	assert.equal(h.state.status, "blocked");
	assert.equal(h.changes, changes + 1);
	await h.hook("agent_settled");
	assert.equal(h.changes, changes + 1);
	assert.equal(h.messages.length, 1);
});

for (const action of ["clear", "replace", "restore"]) {
	test(`${action} discards an unsettled provider error`, async (t) => {
		const h = harness(t);
		await h.command("--for 1m task");
		await h.start();
		await h.end("", "error");
		assert.equal(h.state.active, true);
		if (action === "clear") await h.command("clear");
		else if (action === "replace") await h.command("--for 1m task");
		else await h.hook("session_tree");
		const state = h.state;
		if (action === "replace") {
			await h.start();
			await h.end("", "error");
		}
		await h.hook("agent_settled");
		assert.equal(h.state, state);
		assert.equal(h.state.active, action !== "clear");
	});
}

test("the original deadline can expire during provider backoff", async (t) => {
	const h = harness(t);
	await h.command("--for 10s task");
	await h.start();
	await h.end("", "error");
	assert.equal(h.state.active, true);
	t.mock.timers.tick(10_000);
	assert.equal(h.state.active, false);
	assert.match(h.notifications.at(-1)!, /time budget exhausted/);
	const changes = h.changes;
	await h.hook("agent_settled");
	assert.equal(h.changes, changes);
	assert.equal(h.messages.length, 1);
});

test("duplicate agent_end events do not queue duplicate follow-ups", async (t) => {
	const h = harness(t);
	await h.command("--for 1m task");
	await h.start();
	await h.end();
	await h.end();
	assert.equal(h.messages.length, 2);
	assert.equal(h.messages[1].options.deliverAs, "followUp");
	await h.start();
	await h.end();
	assert.equal(h.messages.length, 3);
	assert.deepEqual(h.followUpAt, [1, 2], "signals once before each immediate follow-up is queued");
});

for (const { name, text, stopReason, hasUI, signal, queued = 1 } of [
	{ name: "a deferred wait", text: "[WAIT:ci poll=2]\n[GOAL:working]", queued: 2 },
	{ name: "a done marker", text: "[GOAL:done]" },
	{ name: "a blocked marker", text: "[GOAL:blocked]" },
	{ name: "a provider error", stopReason: "error" },
	{ name: "an aborted response", stopReason: "aborted", queued: 2 },
	{ name: "a truncated response", stopReason: "length", queued: 2 },
	{ name: "a cancelled run with a completed response", signal: AbortSignal.abort(), queued: 2 },
	{ name: "a headless session", hasUI: false, queued: 2 },
]) {
	test(`does not signal an immediate goal bell for ${name}`, async (t) => {
		const h = harness(t, [], { hasUI, signal });
		await h.command("--for 1m task");
		await h.start();
		await h.end(text, stopReason);
		t.mock.timers.tick(2_000);
		assert.deepEqual(h.followUpAt, []);
		assert.equal(h.messages.length, queued, "existing follow-up scheduling is unchanged");
	});
}

test("processes goal markers after Pi delivers a queued replacement", async (t) => {
	const h = harness(t);
	await h.command("--for 1m original task");
	await h.start();
	await h.end("", "error");
	await h.command("--for 2m replacement task");
	await h.start();
	await h.hook("message_start", { message: { role: "user", content: [{ type: "text", text: "replacement task" }] } });
	await h.end("[GOAL:done]");
	await h.hook("agent_settled");
	assert.equal(h.state.goalText, "replacement task");
	assert.equal(h.state.status, "done");
});

test("arming a replacement during a turn does not queue another follow-up", async (t) => {
	const h = harness(t);
	await h.command("--for 1m original task");
	await h.start();
	await h.command("--for 2m replacement task");
	await h.end();
	assert.equal(h.messages.length, 2);
	assert.equal(h.messages[1].text, "replacement task");
	assert.equal(h.messages[1].options.deliverAs, "followUp");
	assert.equal(h.state.active, true);
});
