/**
 * Bridge: profile-side agent status enrichment.
 *
 * Reads state from existing extension signals and session data,
 * emits composite `agent-status:profile` event for the agent-status writer.
 *
 * Priority:
 *   question blocked → input-required
 *   active subagent  → working
 *   active goal      → working
 *   else             → no bridge task (writer falls back to prompt-derived)
 */

import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";

const BRIDGE_EVENT = "agent-status:profile";

interface SubagentState {
	mode: string;
	agents: string[];
}

interface BridgeTask {
	state: "input-required" | "working" | "submitted";
	summary?: string;
}

interface BridgeMeta {
	pi: {
		mode: string;
		access?: string;
		profile?: string;
		ponytail: string;
		goal: { active: boolean; status: string; text: string };
		subagent: { active: boolean; mode?: string; agents?: string[] };
	};
}

interface BridgeEvent {
	task?: BridgeTask;
	x_meta: BridgeMeta;
}

function reconstructGoalState(ctx: ExtensionContext): { active: boolean; status: string; text: string } {
	const entries = ctx.sessionManager.getBranch();
	let state = { active: false, status: "idle" as string, text: "" };
	for (const entry of entries) {
		if (entry.type !== "custom") continue;
		const custom = entry as any;
		if (custom.customType !== "goal-state") continue;
		const data = custom.data;
		if (data) {
			state = {
				active: data.active === true,
				status: data.status || "idle",
				text: data.goalText || "",
			};
		}
	}
	return state;
}

function reconstructModeState(ctx: ExtensionContext): { mode: string; access?: string; profile?: string } {
	const entries = ctx.sessionManager.getBranch();
	let mode = "build";
	let profile: string | undefined;
	for (const entry of entries) {
		if (entry.type !== "custom") continue;
		const custom = entry as any;
		if (custom.customType !== "build-plan-mode") continue;
		const data = custom.data;
		if (data?.mode) mode = data.mode;
		if (data?.profile) profile = data.profile;
	}
	const access = mode === "plan" ? "read-only" : mode === "brainstorm" ? "read-only" : undefined;
	return { mode, access, profile };
}

function reconstructPonytailMode(ctx: ExtensionContext): string {
	const entries = ctx.sessionManager.getBranch();
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as any;
		if (entry?.type !== "custom" || entry?.customType !== "ponytail-mode") continue;
		return entry?.data?.mode || "full";
	}
	return "full";
}

function buildBridgeEvent(
	questionBlocked: boolean,
	subagent: SubagentState | null,
	ctx: ExtensionContext,
): BridgeEvent {
	const goal = reconstructGoalState(ctx);
	const mode = reconstructModeState(ctx);
	const ponytail = reconstructPonytailMode(ctx);

	let task: BridgeTask | undefined;

	if (questionBlocked) {
		task = { state: "input-required", summary: "Waiting for user input" };
	} else if (subagent) {
		task = {
			state: "working",
			summary: `Subagent: ${subagent.agents.join(", ")}`,
		};
	} else if (goal.active) {
		task = { state: "working", summary: goal.text };
	}

	return {
		...(task ? { task } : {}),
		x_meta: {
			pi: {
				mode: mode.mode,
				access: mode.access,
				profile: mode.profile,
				ponytail,
				goal,
				subagent: {
					active: subagent !== null,
					...(subagent ? { mode: subagent.mode, agents: subagent.agents } : {}),
				},
			},
		},
	};
}

export default function agentStatusBridge(pi: ExtensionAPI) {
	let questionBlocked = false;
	const activeAgents = new Map<string, string>();
	let lastCtx: ExtensionContext | undefined;

	const emit = (ctx: ExtensionContext) => {
		lastCtx = ctx;
		const subagentState = activeAgents.size
			? { mode: activeAgents.size > 1 ? "parallel" : "single", agents: [...activeAgents.values()] }
			: null;
		pi.events.emit(BRIDGE_EVENT, buildBridgeEvent(questionBlocked, subagentState, ctx));
	};

	// Question blocked: herdr:blocked from question.ts
	pi.events.on("herdr:blocked", (data: any) => {
		if (data && typeof data.active === "boolean") {
			questionBlocked = data.active;
			if (lastCtx) emit(lastCtx);
		}
	});

	pi.events.on("goal:changed", () => {
		if (lastCtx) emit(lastCtx);
	});

	// Native lifecycle events cover foreground, background, nested and workflow agents.
	for (const name of ["subagents:created", "subagents:started"]) {
		pi.events.on(name, (data: any) => {
			if (typeof data?.id !== "string") return;
			activeAgents.set(data.id, data.type || "unknown");
			if (lastCtx) emit(lastCtx);
		});
	}
	for (const name of ["subagents:completed", "subagents:failed"]) {
		pi.events.on(name, (data: any) => {
			if (typeof data?.id !== "string") return;
			activeAgents.delete(data.id);
			if (lastCtx) emit(lastCtx);
		});
	}

	// Parent turns do not end background delegation.
	pi.on("before_agent_start", async (_event: any, ctx: ExtensionContext) => {
		emit(ctx);
	});

	pi.on("agent_end", async (_event: any, ctx: ExtensionContext) => {
		emit(ctx);
	});

	// The writer starts in session_start and ignores bridge events until then.
	pi.on("resources_discover", async (_event: any, ctx: ExtensionContext) => {
		emit(ctx);
	});

	pi.on("session_tree", async (_event: any, ctx: ExtensionContext) => {
		emit(ctx);
	});
}
