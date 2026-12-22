import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import completionBell from "../.pi/extensions/completion-bell.ts";

type Handler = (event: unknown, ctx: any) => void;

const successfulEnd = { messages: [{ role: "assistant", stopReason: "stop" }] };

describe("completionBell extension", () => {
	const originalTmux = process.env.TMUX;
	const originalWrite = process.stdout.write;
	let writes: unknown[];

	beforeEach(() => {
		writes = [];
		process.env.TMUX = "/tmp/fake-tmux,1,0";
		process.stdout.write = ((...args: Parameters<typeof process.stdout.write>) => {
			if (args[0] === "\x07") {
				writes.push(args[0]);
				return true;
			}
			return originalWrite.apply(process.stdout, args);
		}) as typeof process.stdout.write;
	});

	afterEach(() => {
		process.stdout.write = originalWrite;
		if (originalTmux === undefined) {
			delete process.env.TMUX;
		} else {
			process.env.TMUX = originalTmux;
		}
	});

	function setup(hasUI = true) {
		const handlers = new Map<string, Handler>();
		const events = new EventEmitter();
		completionBell({ on: (name: string, handler: Handler) => handlers.set(name, handler), events } as any);
		return {
			events,
			emit: (name: string, event: unknown = {}) => handlers.get(name)?.(event, { hasUI }),
		};
	}

	const waitForBell = () => new Promise((resolve) => setTimeout(resolve, 300));

	async function runTurn(hasUI: boolean) {
		const { emit } = setup(hasUI);
		emit("agent_start");
		emit("agent_end", successfulEnd);
		await waitForBell();
	}

	it("does not ring in sessions without a UI", async () => {
		await runTurn(false);
		assert.equal(writes.filter((w) => w === "\x07").length, 0);
	});

	it("does not ring when the parent finishes with an active child", async () => {
		const { events, emit } = setup();
		emit("agent_start");
		events.emit("subagents:created", { id: "child" });
		emit("agent_end", successfulEnd);
		await waitForBell();
		assert.equal(writes.length, 0);
	});

	for (const terminalEvent of ["subagents:completed", "subagents:failed"]) {
		it(`tracks duplicate lifecycle events and multiple children across parent turns until ${terminalEvent}`, async () => {
			const { events, emit } = setup();
			emit("agent_start");
			for (const id of ["first", "second"]) {
				for (const name of ["subagents:created", "subagents:started", "subagents:started"]) {
					events.emit(name, { id });
				}
			}
			events.emit(terminalEvent, { id: "first" });
			emit("agent_end", successfulEnd);
			await waitForBell();
			assert.equal(writes.length, 0, "one unfinished child still suppresses the bell");

			emit("agent_start");
			emit("agent_end", successfulEnd);
			await waitForBell();
			assert.equal(writes.length, 0, "background work survives parent turns");

			events.emit(terminalEvent, { id: "second" });
			await waitForBell();
			assert.equal(writes.length, 0, "child termination does not ring directly");

			emit("agent_start");
			emit("agent_end", successfulEnd);
			await waitForBell();
			assert.equal(writes.length, 1, "parent completion rings after all children finish");
		});
	}

	for (const name of ["subagents:created", "subagents:started"]) {
		it(`cancels a pending bell on ${name} during debounce`, async () => {
			const { events, emit } = setup();
			emit("agent_start");
			emit("agent_end", successfulEnd);
			events.emit(name, { id: "child" });
			events.emit("subagents:completed", { id: "child" });
			await waitForBell();
			assert.equal(writes.length, 0, "even a short-lived child cancels the pending bell");
		});
	}

	for (const stopReason of ["error", "aborted"]) {
		it(`does not ring after ${stopReason}`, async () => {
			const { emit } = setup();
			emit("agent_start");
			emit("agent_end", { messages: [{ role: "assistant", stopReason }] });
			await waitForBell();
			assert.equal(writes.length, 0);
		});
	}

	it("does not ring after a question was answered in the same turn", async () => {
		const { events, emit } = setup();
		emit("agent_start");
		events.emit("herdr:blocked", { active: true, label: "Waiting for user input" });
		events.emit("herdr:blocked", { active: false });
		emit("agent_end", successfulEnd);
		await waitForBell();
		assert.equal(writes.length, 0);
	});

	for (const goalFirst of [true, false]) {
		it(`rings once before the next goal turn when ${goalFirst ? "goal" : "completion bell"} handles agent_end first`, (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			const { events, emit } = setup();
			emit("agent_start");
			emit("turn_start");
			emit("turn_end");
			emit("turn_start");
			assert.equal(writes.length, 0, "tool turns do not ring");
			if (!goalFirst) emit("agent_end", successfulEnd);
			assert.equal(writes.length, 0, "normal completion waits for idle");
			events.emit("goal:follow-up");
			assert.equal(writes.length, 1, "the follow-up signal rings synchronously");
			if (goalFirst) emit("agent_end", successfulEnd);
			t.mock.timers.tick(250);
			assert.equal(writes.length, 1, "the idle bell does not duplicate the immediate bell");

			emit("agent_start");
			emit("turn_start");
			emit("agent_end", successfulEnd);
			t.mock.timers.tick(249);
			assert.equal(writes.length, 1);
			t.mock.timers.tick(1);
			assert.equal(writes.length, 2, "final completion still rings after the debounce");
		});
	}

	for (const [name, data] of [
		["subagents:started", { id: "child" }],
		["herdr:blocked", { active: true }],
		["herdr:blocked", { active: true, label: "Waiting for user input" }],
	] as const) {
		it(`suppresses the immediate goal bell for ${"label" in data ? data.label : name}`, (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			const { events, emit } = setup();
			emit("agent_start");
			events.emit(name, data);
			if ("label" in data) events.emit("herdr:blocked", { active: false });
			events.emit("goal:follow-up");
			emit("agent_end", successfulEnd);
			t.mock.timers.tick(250);
			assert.equal(writes.length, 0);
		});
	}

	it("cancels a pending bell on session shutdown", async () => {
		const { emit } = setup();
		emit("agent_start");
		emit("agent_end", successfulEnd);
		emit("session_shutdown");
		await waitForBell();
		assert.equal(writes.length, 0);
	});

	it("rings once in interactive sessions", async () => {
		await runTurn(true);
		assert.equal(writes.filter((w) => w === "\x07").length, 1);
	});
});
