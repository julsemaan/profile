import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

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
		process.stdout.write = ((chunk: unknown) => {
			writes.push(chunk);
			return true;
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

	async function runTurn(hasUI: boolean) {
		const handlers = new Map<string, Handler>();
		const pi = { on: (name: string, handler: Handler) => handlers.set(name, handler), events: { on: () => {} } };
		completionBell(pi as any);

		const ctx = { hasUI };
		handlers.get("agent_start")?.({}, ctx);
		handlers.get("agent_end")?.(successfulEnd, ctx);
		await new Promise((resolve) => setTimeout(resolve, 300));
	}

	it("does not ring in sessions without a UI", async () => {
		await runTurn(false);
		assert.equal(writes.filter((w) => w === "\x07").length, 0);
	});

	it("rings once in interactive sessions", async () => {
		await runTurn(true);
		assert.equal(writes.filter((w) => w === "\x07").length, 1);
	});
});
