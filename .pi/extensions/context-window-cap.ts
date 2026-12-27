/**
 * Defaults to a 272k context cap to avoid long-context pricing. /max-context can
 * raise or remove the cap for one session, up to the model's native window.
 * Pi uses the live model's contextWindow for context usage and compaction.
 */

import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";

export const MAX_CONTEXT_WINDOW = 272_000;

const STATE_TYPE = "context-window-cap";
const USAGE = "Usage: /max-context [<tokens>|off|reset|help]";
const format = (count: number) => count.toLocaleString("en-US");
const DEFAULT_LIMIT = format(MAX_CONTEXT_WINDOW);
const HELP = `${USAGE}

No argument: show the configured cap, effective window, and model's native window.
500k or 500000: set a 500,000-token cap. Use a positive whole number, optionally with k or K for thousands. Pi never exceeds the model's native window.
off: remove the cap and use the model's native window.
reset: restore the ${DEFAULT_LIMIT}-token default.

The cap applies immediately and survives model switches, reloads, and resumes. New sessions and forks use the default. Above ${DEFAULT_LIMIT} tokens, long-context pricing can apply.`;
const COMPLETIONS = [
	{ value: "help", label: "help", description: "Show usage and examples" },
	{ value: "reset", label: "reset", description: `Restore the ${DEFAULT_LIMIT}-token default` },
	{ value: "off", label: "off", description: "Use the model's native window" },
	{ value: "500k", label: "500k", description: "Example: set a 500,000-token cap" },
];

type ContextLimit = "default" | "off" | number;

function isTokenCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseLimit(arg: string): ContextLimit | undefined {
	if (arg === "off") return "off";
	if (arg === "reset") return "default";
	const match = /^(\d+)(k?)$/.exec(arg);
	if (!match) return;
	const count = Number(match[1]) * (match[2] ? 1_000 : 1);
	if (isTokenCount(count)) return count;
}

export default function contextWindowCap(pi: ExtensionAPI) {
	let limit: ContextLimit = "default";
	const nativeWindows = new Map<NonNullable<ExtensionContext["model"]>, number>();

	const applyLimit = (ctx: ExtensionContext) => {
		const model = ctx.model;
		if (!model) return;
		const nativeWindow = nativeWindows.get(model) ?? model.contextWindow;
		const window = limit === "off" ? nativeWindow : Math.min(nativeWindow, limit === "default" ? MAX_CONTEXT_WINDOW : limit);
		if (model.contextWindow !== window) {
			nativeWindows.set(model, nativeWindow);
			model.contextWindow = window;
		}
	};

	const describeLimit = (ctx: ExtensionContext) => {
		const configured = limit === "default" ? `${DEFAULT_LIMIT} (default)` : limit === "off" ? "off" : format(limit);
		const model = ctx.model;
		if (!model) return `Configured: ${configured}; no model selected.`;
		const nativeWindow = nativeWindows.get(model) ?? model.contextWindow;
		return `Configured: ${configured}; effective: ${format(model.contextWindow)}; model native: ${format(nativeWindow)} tokens.`;
	};

	pi.on("session_start", (_event, ctx) => {
		limit = "default";
		const sessionId = ctx.sessionManager.getSessionId();
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type !== "custom" || entry.customType !== STATE_TYPE) continue;
			const data = entry.data as { sessionId?: unknown; limit?: unknown } | undefined;
			// Forks can copy entries, but the setting belongs to the original session.
			if (data?.sessionId !== sessionId) continue;
			if (data.limit === "default" || data.limit === "off" || isTokenCount(data.limit)) limit = data.limit;
		}
		applyLimit(ctx);
	});
	pi.on("model_select", (_event, ctx) => applyLimit(ctx));
	// A same-ID model refresh may skip model_select. Apply before Pi checks compaction.
	pi.on("input", (_event, ctx) => applyLimit(ctx));
	// Safety net for runs that don't go through the input hook.
	pi.on("agent_start", (_event, ctx) => applyLimit(ctx));
	pi.on("session_shutdown", () => {
		for (const [model, nativeWindow] of nativeWindows) model.contextWindow = nativeWindow;
		nativeWindows.clear();
	});

	pi.registerCommand("max-context", {
		description: "Show context limits or set a session cap: 500k, off, reset, help",
		getArgumentCompletions: (prefix) => {
			const query = prefix.trimStart().toLowerCase();
			const matches = COMPLETIONS.filter(({ value }) => value.startsWith(query));
			return matches.length ? matches : null;
		},
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg === "help" || arg === "--help") {
				ctx.ui.notify(HELP, "info");
				return;
			}
			if (arg) {
				const next = parseLimit(arg);
				if (next === undefined) {
					ctx.ui.notify(`${USAGE}\nRun /max-context help for examples.`, "error");
					return;
				}
				pi.appendEntry(STATE_TYPE, { sessionId: ctx.sessionManager.getSessionId(), limit: next });
				limit = next;
			}
			applyLimit(ctx);
			ctx.ui.notify(describeLimit(ctx), "info");
		},
	});
}
