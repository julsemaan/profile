import { test } from "node:test";
import assert from "node:assert/strict";
import bridge from "../agent-status-bridge.ts";
import goal from "../goal.ts";

function harness(entries: { type: string; customType: string; data: any }[] = []) {
	const hooks = new Map<string, Function[]>();
	const listeners = new Map<string, Function[]>();
	const followUps: string[] = [];
	let latest: any;
	let enabled = false;
	let goalCommand: Function;
	const ctx = {
		isIdle: () => true,
		sessionManager: { getBranch: () => entries },
		ui: { setStatus() {}, notify() {}, theme: { fg: (_color: string, text: string) => text } },
	};
	const events = {
		on(name: string, fn: Function) { listeners.set(name, [...(listeners.get(name) || []), fn]); },
		emit(name: string, data: any) {
			for (const fn of listeners.get(name) || []) fn(data);
		},
	};
	const pi = {
		events,
		on(name: string, fn: Function) { hooks.set(name, [...(hooks.get(name) || []), fn]); },
		appendEntry(customType: string, data: any) { entries.push({ type: "custom", customType, data }); },
		registerCommand(_name: string, command: { handler: Function }) { goalCommand = command.handler; },
		sendUserMessage(text: string) { followUps.push(text); },
	};
	bridge(pi as any);
	goal(pi as any);
	// Like the pinned writer, discard bridge events until the writer's own startup hook runs.
	pi.on("session_start", () => { enabled = true; });
	events.on("agent-status:profile", (data: any) => { if (enabled) latest = data; });
	return {
		events, entries, followUps,
		get latest() { return latest; },
		async hook(name: string, event = {}) {
			for (const fn of hooks.get(name) || []) await fn(event, ctx);
		},
		goalCommand: (args: string) => goalCommand(args, ctx),
	};
}

const goalText = "Wait for the build";
const persistedGoal = () => ({
	type: "custom", customType: "goal-state", data: { active: true, status: "working", goalText, deadline: new Date(Date.now() + 1800000).toISOString() },
});
const goalTask = { state: "working", summary: goalText };

async function endTurn(h: ReturnType<typeof harness>, text: string, stopReason = "stop") {
	await h.hook("agent_start");
	await h.hook("agent_end", { messages: [{ role: "assistant", stopReason, content: [{ type: "text", text }] }] });
}

test("publishes a resumed goal after the writer starts, without a model turn", async () => {
	const h = harness([persistedGoal()]);
	await h.hook("session_start", { reason: "resume" });
	assert.equal(h.latest, undefined);
	await h.hook("resources_discover");
	assert.deepEqual(h.latest.task, goalTask);

	await h.goalCommand("clear");
	assert.equal(h.latest.task, undefined);
	assert.equal(h.latest.x_meta.pi.goal.status, "idle");
});

test("keeps a goal Working between follow-ups and while waiting for a poll", async () => {
	const h = harness([persistedGoal()]);
	await h.hook("session_start");
	await h.hook("resources_discover");
	await endTurn(h, "[GOAL:working]");
	assert.equal(h.followUps.length, 1);
	assert.deepEqual(h.latest.task, goalTask);

	await endTurn(h, "[WAIT:build poll=300]\n[GOAL:working]");
	assert.equal(h.entries.at(-1)?.data.waitReason, "build");
	assert.equal(h.followUps.length, 1);
	assert.deepEqual(h.latest.task, goalTask);
	await h.goalCommand("clear");
	assert.equal(h.latest.task, undefined);
});

test("keeps the working override through provider retry and the recovered poll wait", async () => {
	const h = harness([persistedGoal()]);
	await h.hook("session_start");
	await h.hook("resources_discover");
	await endTurn(h, "", "error");
	assert.deepEqual(h.latest.task, goalTask);
	assert.equal(h.followUps.length, 0);

	h.events.emit("herdr:blocked", { active: true });
	assert.equal(h.latest.task.state, "input-required");
	h.events.emit("herdr:blocked", { active: false });
	assert.deepEqual(h.latest.task, goalTask);

	await endTurn(h, "[WAIT:build poll=300]\n[GOAL:working]");
	await h.hook("agent_settled");
	assert.equal(h.entries.at(-1)?.data.waitReason, "build");
	assert.equal(h.followUps.length, 0);
	assert.deepEqual(h.latest.task, goalTask);
	await h.goalCommand("clear");
	assert.equal(h.latest.task, undefined);
});

test("removes the override when Pi settles with an unrecovered provider error", async () => {
	const h = harness([persistedGoal()]);
	await h.hook("session_start");
	await h.hook("resources_discover");
	await endTurn(h, "", "error");
	assert.deepEqual(h.latest.task, goalTask);
	await h.hook("agent_settled");
	assert.equal(h.latest.task, undefined);
	assert.equal(h.latest.x_meta.pi.goal.status, "blocked");
});

for (const status of ["done", "blocked"]) {
	test(`removes the goal override on [GOAL:${status}] even when the bridge handles agent_end first`, async () => {
		const h = harness([persistedGoal()]);
		await h.hook("session_start");
		await h.hook("resources_discover");
		await endTurn(h, `[GOAL:${status}]`);
		assert.equal(h.latest.task, undefined);
		assert.equal(h.latest.x_meta.pi.goal.status, status);
	});
}

test("expiry removes the goal override without a model turn", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
	const h = harness([persistedGoal()]);
	await h.hook("session_start");
	await h.hook("resources_discover");
	assert.deepEqual(h.latest.task, goalTask);
	t.mock.timers.tick(1800000);
	assert.equal(h.latest.task, undefined);
	assert.equal(h.latest.x_meta.pi.goal.active, false);
	assert.equal(h.latest.x_meta.pi.goal.status, "blocked");
});

test("native lifecycle tracks concurrent IDs and background work across parent end", async () => {
	const h = harness();
	await h.hook("session_start");
	await h.hook("resources_discover");
	h.events.emit("subagents:started", { id: "a", type: "worker" });
	h.events.emit("subagents:created", { id: "a", type: "worker" });
	assert.deepEqual(h.latest.x_meta.pi.subagent.agents, ["worker"]);
	h.events.emit("subagents:started", { id: "b", type: "worker", workflowId: "wf" });
	assert.equal(h.latest.x_meta.pi.subagent.mode, "parallel");
	await h.hook("agent_end");
	assert.equal(h.latest.task.state, "working");
	h.events.emit("subagents:completed", { id: "a" });
	assert.deepEqual(h.latest.x_meta.pi.subagent.agents, ["worker"]);
	h.events.emit("subagents:failed", { id: "missing" });
	assert.equal(h.latest.x_meta.pi.subagent.active, true);
	h.events.emit("subagents:failed", { id: "b", status: "aborted" });
	assert.equal(h.latest.x_meta.pi.subagent.active, false);
	assert.equal(h.latest.task, undefined);
});

test("question blocking takes priority and unblocking restores delegation", async () => {
	const h = harness([persistedGoal()]);
	await h.hook("session_start");
	await h.hook("resources_discover");
	h.events.emit("subagents:started", { id: "nested", type: "explore", parentAgentId: "parent" });
	assert.equal(h.latest.task.summary, "Subagent: explore");
	h.events.emit("herdr:blocked", { active: true });
	assert.equal(h.latest.task.state, "input-required");
	await h.goalCommand("clear");
	assert.equal(h.latest.task.state, "input-required");
	assert.equal(h.latest.x_meta.pi.goal.active, false);
	h.events.emit("herdr:blocked", { active: false });
	assert.equal(h.latest.task.summary, "Subagent: explore");
	h.events.emit("subagents:completed", { id: "nested" });
	assert.equal(h.latest.task, undefined);
});
