import { describe, it } from "node:test";
import assert from "node:assert/strict";

import contextWindowCap, { MAX_CONTEXT_WINDOW } from "../.pi/extensions/context-window-cap.ts";

type Model = { contextWindow: number };
type Entry = { type: "custom"; customType: string; data: unknown };

function setup(sessionId = "original", entries: Entry[] = [], initialModel: Model | undefined = { contextWindow: 1_000_000 }) {
	const notifications: { message: string; type: string }[] = [];
	const ctx = {
		model: initialModel,
		sessionManager: { getSessionId: () => sessionId, getEntries: () => entries.slice() },
		ui: { notify: (message: string, type: string) => notifications.push({ message, type }) },
	};
	const handlers = new Map<string, (event: { reason?: string }, context: typeof ctx) => void>();
	const commands = new Map<string, {
		handler: (args: string, context: typeof ctx) => Promise<void>;
		getArgumentCompletions: (prefix: string) => { value: string; label: string; description?: string }[] | null;
	}>();
	contextWindowCap({
		on: handlers.set.bind(handlers),
		registerCommand: commands.set.bind(commands),
		appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
	} as unknown as Parameters<typeof contextWindowCap>[0]);
	return {
		ctx, entries, notifications,
		emit: (name: string, reason?: string) => handlers.get(name)!({ reason }, ctx),
		command: (args: string) => commands.get("max-context")!.handler(args, ctx),
		complete: (prefix: string) => commands.get("max-context")!.getArgumentCompletions(prefix),
	};
}

describe("contextWindowCap extension", () => {
	it("applies the default cap from each model hook", () => {
		const pi = setup();
		for (const hook of ["session_start", "model_select", "input", "agent_start"]) {
			const model = pi.ctx.model = { contextWindow: 1_000_000 };
			pi.emit(hook);
			assert.equal(model.contextWindow, MAX_CONTEXT_WINDOW, `${hook} did not cap the model`);
		}
	});

	it("leaves smaller and equal native windows alone and handles no model", async () => {
		const pi = setup();
		pi.emit("session_start");
		for (const nativeWindow of [128_000, MAX_CONTEXT_WINDOW]) {
			const model = pi.ctx.model = { contextWindow: nativeWindow };
			pi.emit("model_select");
			assert.equal(model.contextWindow, nativeWindow);
		}
		pi.ctx.model = undefined;
		pi.emit("agent_start");
		await pi.command("500k");
		assert.match(pi.notifications.at(-1)!.message, /no model selected/i);
		const model = pi.ctx.model = { contextWindow: 1_000_000 };
		pi.emit("model_select");
		assert.equal(model.contextWindow, 500_000);
	});

	it("reports the configured, effective and native windows without writing an entry", async () => {
		const pi = setup("original", [], { contextWindow: 128_000 });
		pi.emit("session_start");
		await pi.command("  ");
		assert.match(pi.notifications.at(-1)!.message, /configured:.*272,000.*effective:.*128,000.*native:.*128,000/i);
		assert.equal(pi.entries.length, 0);
	});

	it("suggests actions and a numeric example, filtered by the typed prefix", () => {
		const pi = setup();
		const suggestions = pi.complete("")!;
		assert.deepEqual(suggestions.map(({ value }) => value), ["help", "reset", "off", "500k"]);
		assert.ok(suggestions.every(({ description }) => description));
		assert.deepEqual(pi.complete("RE")?.map(({ value }) => value), ["reset"]);
		assert.equal(pi.complete("123456"), null);
	});

	it("explains the syntax, default, native limit and pricing without changing the cap", async () => {
		const pi = setup();
		pi.emit("session_start");
		await pi.command("600k");
		for (const arg of ["help", "--help"]) {
			await pi.command(arg);
			const { message, type } = pi.notifications.at(-1)!;
			assert.equal(type, "info");
			for (const detail of ["Usage: /max-context", "500000", "500k", "native", "272,000", "pricing", "resume"]) {
				assert.ok(message.includes(detail), `Help missing ${detail}`);
			}
			assert.equal(pi.ctx.model!.contextWindow, 600_000);
			assert.equal(pi.entries.length, 1);
		}
	});

	it("accepts raw counts and k or K, and can lift the cap or restore the default", async () => {
		const pi = setup();
		pi.emit("session_start");
		for (const [args, expected] of [
			[" 500k ", 500_000], ["100000", 100_000], ["600K", 600_000], ["off", 1_000_000], ["reset", MAX_CONTEXT_WINDOW],
		] as const) {
			await pi.command(args);
			assert.equal(pi.ctx.model!.contextWindow, expected);
			assert.match(pi.notifications.at(-1)!.message, new RegExp(`effective: ${expected.toLocaleString("en-US")}`, "i"));
		}
	});

	it("rejects invalid arguments without changing or persisting the setting", async () => {
		const pi = setup();
		pi.emit("session_start");
		await pi.command("500k");
		for (const args of ["0", "0k", "-1", "+1", "1.5k", "1e3", "500 k", "500k off", "status", "9007199254740992", "9007199254741k"]) {
			await pi.command(args);
			assert.equal(pi.notifications.at(-1)!.type, "error", args);
			assert.match(pi.notifications.at(-1)!.message, /Usage: \/max-context.*\/max-context help/s, args);
			assert.equal(pi.ctx.model!.contextWindow, 500_000, args);
			assert.equal(pi.entries.length, 1, args);
		}
	});

	it("keeps the requested limit across switches and repeated runs, then restores mutated models on shutdown", async () => {
		const small = { contextWindow: 128_000 };
		const pi = setup("original", [], small);
		pi.emit("session_start");
		await pi.command("500k");
		assert.equal(small.contextWindow, 128_000);
		const large = pi.ctx.model = { contextWindow: 1_000_000 };
		pi.emit("model_select");
		assert.equal(large.contextWindow, 500_000);
		const refreshed = pi.ctx.model = { contextWindow: 750_000 };
		pi.emit("input");
		assert.equal(refreshed.contextWindow, 500_000);
		const replacement = pi.ctx.model = { contextWindow: 800_000 };
		for (let i = 0; i < 2; i++) {
			pi.emit("agent_start");
			assert.equal(replacement.contextWindow, 500_000);
		}
		pi.emit("session_shutdown");
		assert.equal(refreshed.contextWindow, 750_000);
		assert.equal(replacement.contextWindow, 800_000);
		assert.equal(large.contextWindow, 1_000_000);
		assert.equal(small.contextWindow, 128_000);
	});

	it("reloads the latest valid setting for the session and resumes after off and reset", async () => {
		const model = { contextWindow: 1_000_000 };
		const original = setup("original", [], model);
		original.emit("session_start");
		await original.command("500k");
		await original.command("600k");
		const { entries } = original;
		const { customType } = entries[0];
		entries.push({ type: "custom", customType, data: { sessionId: "original", limit: 0 } });
		entries.push({ type: "custom", customType, data: null });
		original.emit("session_shutdown", "reload");

		const reloaded = setup("original", entries, model);
		reloaded.emit("session_start", "reload");
		assert.equal(model.contextWindow, 600_000);
		await reloaded.command("off");
		reloaded.emit("session_shutdown", "new");

		const resumed = setup("original", entries, model);
		resumed.emit("session_start", "resume");
		assert.equal(model.contextWindow, 1_000_000);
		await resumed.command("reset");
		resumed.emit("session_shutdown", "quit");
		const restarted = setup("original", entries, model);
		restarted.emit("session_start", "startup");
		assert.equal(model.contextWindow, MAX_CONTEXT_WINDOW);
		await restarted.command("");
		assert.match(restarted.notifications.at(-1)!.message, /default/i);
	});

	it("starts new sessions and forks at the default even if the fork copied an override", async () => {
		const original = setup();
		original.emit("session_start");
		await original.command("500k");
		original.emit("session_shutdown", "fork");
		const fresh = setup("new");
		fresh.emit("session_start", "new");
		assert.equal(fresh.ctx.model!.contextWindow, MAX_CONTEXT_WINDOW);
		const fork = setup("fork", original.entries.slice(), original.ctx.model);
		fork.emit("session_start", "fork");
		assert.equal(fork.ctx.model!.contextWindow, MAX_CONTEXT_WINDOW);
		fork.emit("session_shutdown", "quit");
		const reopenedFork = setup("fork", fork.entries, fork.ctx.model);
		reopenedFork.emit("session_start", "startup");
		assert.equal(reopenedFork.ctx.model!.contextWindow, MAX_CONTEXT_WINDOW);
	});
});
