import { test } from "node:test";
import assert from "node:assert/strict";
import bridge from "../agent-status-bridge.ts";

function harness() {
	const hooks = new Map<string, Function>();
	const listeners = new Map<string, Function[]>();
	let latest: any;
	const events = {
		on(name: string, fn: Function) { listeners.set(name, [...(listeners.get(name) || []), fn]); },
		emit(name: string, data: any) {
			if (name === "agent-status:profile") latest = data;
			for (const fn of listeners.get(name) || []) fn(data);
		},
	};
	bridge({ events, on(name: string, fn: Function) { hooks.set(name, fn); } } as any);
	const ctx = { sessionManager: { getBranch: () => [] } };
	return { events, get latest() { return latest; }, hook: (name: string) => hooks.get(name)?.({}, ctx) };
}

test("native lifecycle tracks concurrent IDs and background work across parent end", async () => {
	const h = harness();
	await h.hook("session_start");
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
	const h = harness();
	await h.hook("before_agent_start");
	h.events.emit("herdr:blocked", { active: true });
	h.events.emit("subagents:started", { id: "nested", type: "explore", parentAgentId: "parent" });
	assert.equal(h.latest.task.state, "input-required");
	await h.hook("agent_end");
	assert.equal(h.latest.task.state, "input-required");
	h.events.emit("herdr:blocked", { active: false });
	assert.equal(h.latest.task.summary, "Subagent: explore");
	h.events.emit("subagents:completed", { id: "nested" });
	assert.equal(h.latest.task, undefined);
});
