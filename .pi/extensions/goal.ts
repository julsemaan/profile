import type { AssistantMessage, TextContent } from "@mariozechner/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";

type GoalStatus = "working" | "done" | "blocked" | "idle";

type GoalState = {
	active: boolean;
	goalText: string;
	status: GoalStatus;
	deadline?: string;
	waitReason?: string;
	pollSeconds?: number;
	resumeAt?: string;
};

type WaitState = {
	reason: string;
	pollSeconds: number;
	resumeAt: string;
};

const STATE_TYPE = "goal-state";
const STATUS_KEY = "goal";
const USAGE = "Usage: /goal --for <duration> <task> | /goal clear | /goal done | /goal blocked. Duration: positive integer s, m, or h, e.g. 30m.";
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;
const DEFAULT_WAIT_POLL_SECONDS = 300;
const BUSY_RETRY_SECONDS = 15;
const FOLLOW_UP_PROMPT = "Continue working toward current goal. Do next best step. End with goal marker.";
const GOAL_LINE_RE = /^\[GOAL:(working|done|blocked)\]$/;
const WAIT_LINE_RE = /^\[WAIT:([^\s\]]+)(?:\s+poll=(\d+))?(?:\s+[^\]]+)?\]$/;

function createIdleState(): GoalState {
	return {
		active: false,
		goalText: "",
		status: "idle",
	};
}

function normalizeStatus(value: unknown): GoalStatus {
	return value === "working" || value === "done" || value === "blocked" || value === "idle"
		? value
		: "idle";
}

function normalizePollSeconds(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
	return Math.floor(value);
}

function normalizeTimestamp(value: unknown): string | undefined {
	if (typeof value !== "string" || !value.trim()) return undefined;
	const timestamp = Date.parse(value);
	return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

function normalizeWaitState(raw: Partial<GoalState>): Pick<GoalState, "waitReason" | "pollSeconds" | "resumeAt"> {
	const waitReason = typeof raw.waitReason === "string" && raw.waitReason.trim() ? raw.waitReason.trim() : undefined;
	const pollSeconds = normalizePollSeconds(raw.pollSeconds);
	const resumeAt = normalizeTimestamp(raw.resumeAt);
	if (!waitReason || !pollSeconds || !resumeAt) {
		return {};
	}
	return { waitReason, pollSeconds, resumeAt };
}

function normalizeState(data: unknown): GoalState {
	const raw = (typeof data === "object" && data !== null ? data : {}) as Partial<GoalState>;
	const goalText = typeof raw.goalText === "string" ? raw.goalText : "";
	const status = normalizeStatus(raw.status);
	const deadline = normalizeTimestamp(raw.deadline);
	const active = raw.active === true && goalText.trim().length > 0 && status === "working";

	return {
		active,
		goalText: goalText.trim(),
		status: active ? "working" : goalText.trim() ? status : "idle",
		deadline,
		...normalizeWaitState(raw),
	};
}

function reconstructState(ctx: ExtensionContext): GoalState {
	const entries = ctx.sessionManager.getBranch?.() || ctx.sessionManager.getEntries?.() || [];
	let state = createIdleState();

	for (const entry of entries) {
		const custom = entry as { type?: string; customType?: string; data?: unknown };
		if (custom.type !== "custom" || custom.customType !== STATE_TYPE) continue;
		state = normalizeState(custom.data);
	}

	return state;
}

function isAssistantMessage(value: unknown): value is AssistantMessage {
	return (
		typeof value === "object" &&
		value !== null &&
		"role" in value &&
		(value as { role?: string }).role === "assistant" &&
		"content" in value &&
		Array.isArray((value as { content?: unknown }).content)
	);
}

function getAssistantText(message: AssistantMessage): string {
	return message.content
		.filter((part): part is TextContent => part.type === "text")
		.map((part) => part.text)
		.join("\n")
		.trim();
}

function parseWaitLine(line: string): WaitState | undefined {
	const match = line.match(WAIT_LINE_RE);
	if (!match) return undefined;
	const reason = match[1]?.trim();
	const pollSeconds = match[2] ? Number.parseInt(match[2], 10) : DEFAULT_WAIT_POLL_SECONDS;
	if (!reason || !Number.isFinite(pollSeconds) || pollSeconds <= 0) return undefined;
	return {
		reason,
		pollSeconds,
		resumeAt: new Date(Date.now() + pollSeconds * 1000).toISOString(),
	};
}

function parseFinalMarkers(text: string): {
	goal?: Exclude<GoalStatus, "idle">;
	wait?: WaitState;
} {
	const lines = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	if (!lines.length) return {};

	const goalMatch = lines.at(-1)?.match(GOAL_LINE_RE);
	if (!goalMatch) return {};
	const goal = goalMatch[1] as Exclude<GoalStatus, "idle">;
	const wait = lines.length >= 2 ? parseWaitLine(lines[lines.length - 2] || "") : undefined;
	return { goal, wait };
}

function formatWaitStatus(state: GoalState): string | undefined {
	if (!state.waitReason || !state.resumeAt) return undefined;
	return `${state.waitReason} until ${state.resumeAt}`;
}

function buildStatusText(ctx: ExtensionContext, state: GoalState): string | undefined {
	if (state.active) {
		const waitStatus = formatWaitStatus(state);
		const label = waitStatus
			? `🎯 goal · waiting(${waitStatus}) · deadline ${state.deadline}`
			: `🎯 goal · working · deadline ${state.deadline}`;
		return ctx.ui.theme.fg("accent", label);
	}
	if (state.status === "done") {
		return ctx.ui.theme.fg("success", "🎯 goal · done");
	}
	if (state.status === "blocked") {
		return ctx.ui.theme.fg("warning", "🎯 goal · blocked");
	}
	return undefined;
}

function summarizeState(state: GoalState): string {
	if (!state.goalText) {
		return `No goal. ${USAGE}`;
	}
	return [
		`Goal: ${state.goalText}`,
		`Status: ${state.status}${state.active ? " (active)" : ""}`,
		`Deadline: ${state.deadline ?? "none, restart with /goal --for <duration> <task>"}`,
		`Wait: ${state.waitReason ? `${state.waitReason} @ ${state.resumeAt}` : "none"}`,
	].join("\n");
}

export default function goalExtension(pi: ExtensionAPI) {
	let state = createIdleState();
	let agentActive = false;
	let awaitingGoalPrompt = false;
	let providerErrorPending = false;
	let waitTimer: ReturnType<typeof setTimeout> | undefined;
	let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
	let lastCtx: ExtensionContext | undefined;

	const clearWaitTimer = () => {
		if (!waitTimer) return;
		clearTimeout(waitTimer);
		waitTimer = undefined;
	};

	const resetGoalWork = () => {
		awaitingGoalPrompt = false;
		providerErrorPending = false;
		clearWaitTimer();
		if (deadlineTimer) clearTimeout(deadlineTimer);
		deadlineTimer = undefined;
	};

	const persistState = (ctx: ExtensionContext) => {
		lastCtx = ctx;
		pi.appendEntry(STATE_TYPE, state);
		pi.events.emit("goal:changed", undefined);
		ctx.ui.setStatus(STATUS_KEY, buildStatusText(ctx, state));
	};

	const clearWaitState = () => {
		state = {
			...state,
			waitReason: undefined,
			pollSeconds: undefined,
			resumeAt: undefined,
		};
	};

	const stopGoal = (ctx: ExtensionContext, status: Exclude<GoalStatus, "working" | "idle">, reason?: string) => {
		resetGoalWork();
		clearWaitState();
		state = {
			...state,
			active: false,
			status,
		};
		persistState(ctx);
		if (reason) ctx.ui.notify(reason, status === "done" ? "info" : "warning");
	};

	const clearGoal = (ctx: ExtensionContext, notify = true) => {
		resetGoalWork();
		state = createIdleState();
		persistState(ctx);
		if (notify) ctx.ui.notify("Goal cleared.", "info");
	};

	const expireGoal = (ctx: ExtensionContext): boolean => {
		if (!state.active) return false;
		if (state.deadline && Date.parse(state.deadline) > Date.now()) return false;
		stopGoal(ctx, "blocked", state.deadline
			? "Goal stopped: time budget exhausted."
			: "Goal stopped: missing or invalid deadline. Restart with /goal --for <duration> <task>.");
		return true;
	};

	const scheduleDeadline = (ctx: ExtensionContext) => {
		if (deadlineTimer) clearTimeout(deadlineTimer);
		deadlineTimer = undefined;
		if (!state.active || !state.deadline) return;
		const delayMs = Math.max(0, Date.parse(state.deadline) - Date.now());
		deadlineTimer = setTimeout(() => {
			deadlineTimer = undefined;
			const activeCtx = lastCtx ?? ctx;
			if (Date.parse(state.deadline!) > Date.now()) {
				scheduleDeadline(activeCtx);
				return;
			}
			clearWaitTimer();
			// Only an active response and its tools defer expiry, not manual compaction.
			if (!agentActive) expireGoal(activeCtx);
		}, Math.min(delayMs, MAX_TIMER_DELAY_MS));
		deadlineTimer.unref?.();
	};

	const scheduleWaitResume = (ctx: ExtensionContext, resumeOverride?: WaitState) => {
		lastCtx = ctx;
		clearWaitTimer();
		const waitReason = resumeOverride?.reason ?? state.waitReason;
		const pollSeconds = resumeOverride?.pollSeconds ?? state.pollSeconds;
		const resumeAt = resumeOverride?.resumeAt ?? state.resumeAt;
		if (!state.active || !state.goalText || !waitReason || !pollSeconds || !resumeAt) return;

		const delayMs = Math.max(0, Date.parse(resumeAt) - Date.now());
		waitTimer = setTimeout(() => {
			waitTimer = undefined;
			const activeCtx = lastCtx;
			if (!activeCtx || !state.active || !state.goalText) return;
			if (!state.deadline || Date.parse(state.deadline) <= Date.now()) {
				if (!agentActive) expireGoal(activeCtx);
				return;
			}
			if (Date.parse(resumeAt) > Date.now()) {
				scheduleWaitResume(activeCtx);
				return;
			}
			if (agentActive || !activeCtx.isIdle()) {
				state = {
					...state,
					waitReason,
					pollSeconds,
					resumeAt: new Date(Date.now() + BUSY_RETRY_SECONDS * 1000).toISOString(),
				};
				persistState(activeCtx);
				scheduleWaitResume(activeCtx);
				return;
			}

			clearWaitState();
			persistState(activeCtx);
			pi.sendUserMessage(state.goalText, { deliverAs: "followUp" });
			activeCtx.ui.notify(`Goal resumed: ${state.goalText}`, "info");
		}, Math.min(delayMs, MAX_TIMER_DELAY_MS));
		waitTimer.unref?.();
	};

	pi.registerCommand("goal", {
		description: `Start, inspect, or clear persistent goal loop. ${USAGE}`,
		handler: async (args, ctx) => {
			lastCtx = ctx;
			const raw = args.trim();
			if (!raw) {
				ctx.ui.notify(summarizeState(state), "info");
				return;
			}

			if (raw === "clear") {
				clearGoal(ctx);
				return;
			}

			if (raw === "done") {
				if (!state.goalText) {
					ctx.ui.notify("No goal to mark done.", "warning");
					return;
				}
				stopGoal(ctx, "done", "Goal marked done.");
				return;
			}

			if (raw === "blocked") {
				if (!state.goalText) {
					ctx.ui.notify("No goal to mark blocked.", "warning");
					return;
				}
				stopGoal(ctx, "blocked", "Goal marked blocked.");
				return;
			}

			const match = raw.match(/^--for\s+(\d+)([smh])\s+([\s\S]+)$/);
			const durationMs = match ? Number(match[1]) * (match[2] === "h" ? 3600000 : match[2] === "m" ? 60000 : 1000) : 0;
			const deadlineMs = Date.now() + durationMs;
			if (!match || !match[3].trim() || !Number.isSafeInteger(durationMs) || durationMs <= 0 || !Number.isFinite(new Date(deadlineMs).getTime())) {
				ctx.ui.notify(USAGE, "warning");
				return;
			}
			const goalText = match[3].trim();

			resetGoalWork();
			state = {
				active: true,
				goalText,
				status: "working",
				deadline: new Date(deadlineMs).toISOString(),
				waitReason: undefined,
				pollSeconds: undefined,
				resumeAt: undefined,
			};
			persistState(ctx);
			scheduleDeadline(ctx);
			pi.setSessionName(goalText);
			ctx.ui.notify(`Goal started: ${goalText}`, "info");

			if (ctx.isIdle()) {
				pi.sendUserMessage(goalText);
			} else {
				awaitingGoalPrompt = true;
				pi.sendUserMessage(goalText, { deliverAs: "followUp" });
				ctx.ui.notify("Goal armed. Applies next turn.", "info");
			}
		},
	});

	const restoreState = (ctx: ExtensionContext) => {
		resetGoalWork();
		agentActive = false;
		lastCtx = ctx;
		state = reconstructState(ctx);
		if (expireGoal(ctx)) return;
		ctx.ui.setStatus(STATUS_KEY, buildStatusText(ctx, state));
		scheduleDeadline(ctx);
		scheduleWaitResume(ctx);
	};

	pi.on("session_start", async (_event, ctx) => restoreState(ctx));
	pi.on("session_tree", async (_event, ctx) => restoreState(ctx));
	pi.on("session_shutdown", async () => {
		resetGoalWork();
		lastCtx = undefined;
	});

	pi.on("agent_start", async () => {
		agentActive = true;
	});

	pi.on("message_start", async ({ message }) => {
		// Pi may retry the old prompt before delivering the queued goal prompt.
		if (!awaitingGoalPrompt || message.role !== "user") return;
		const { content } = message;
		const text = typeof content === "string" ? content : content[0]?.type === "text" ? content[0].text : undefined;
		if (text === state.goalText) awaitingGoalPrompt = false;
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (!agentActive) expireGoal(ctx);
		if (!state.active) {
			delete event.systemPromptOptions.sections.profile_goal;
			return;
		}
		event.systemPromptOptions.sections.profile_goal = `[GOAL ACTIVE]\nCurrent goal: ${state.goalText}\nDeadline: ${state.deadline}\nAt the deadline, finish the current response and its tools, then stop. Do not start further goal work.\nContinue working toward this goal.\nDo not stop early for partial progress.\nAsk user only if blocked or ambiguity prevents progress.\nIf deferred external wait needed, final lines must be: [exit] ..., optional [WAIT:<reason> poll=<seconds>], then final [GOAL:working|done|blocked].\nEnd every assistant message with exactly one final-line goal marker: [GOAL:working] or [GOAL:done] or [GOAL:blocked].`;
	});

	pi.on("agent_end", async (event, ctx) => {
		lastCtx = ctx;
		if (!agentActive) return;
		agentActive = false;

		if (!state.active) return;
		if (awaitingGoalPrompt) {
			expireGoal(ctx);
			return;
		}

		const message = event.messages?.findLast(isAssistantMessage);
		if (message?.stopReason === "error") {
			// Pi decides whether to retry after this event, before agent_settled.
			if (!expireGoal(ctx)) providerErrorPending = true;
			return;
		}
		if (providerErrorPending && (!message || message.stopReason === "aborted")) {
			expireGoal(ctx);
			return;
		}
		providerErrorPending = false;
		const { goal: marker, wait } = parseFinalMarkers(message ? getAssistantText(message) : "");

		if (marker === "done") {
			stopGoal(ctx, "done", "Goal done.");
			return;
		}

		if (marker === "blocked") {
			stopGoal(ctx, "blocked", "Goal blocked.");
			return;
		}

		if (expireGoal(ctx)) return;

		if (marker !== "working") {
			stopGoal(ctx, "blocked", "Goal stopped: missing or malformed goal marker.");
			return;
		}

		if (wait) {
			state = {
				...state,
				waitReason: wait.reason,
				pollSeconds: wait.pollSeconds,
				resumeAt: wait.resumeAt,
			};
			persistState(ctx);
			scheduleWaitResume(ctx, wait);
			return;
		}

		clearWaitState();
		persistState(ctx);
		if (ctx.hasUI && message?.stopReason === "stop" && !ctx.signal?.aborted) {
			pi.events.emit("goal:follow-up", undefined);
		}
		pi.sendUserMessage(FOLLOW_UP_PROMPT, { deliverAs: "followUp" });
	});

	pi.on("agent_settled", async (_event, ctx) => {
		awaitingGoalPrompt = false;
		if (!providerErrorPending || expireGoal(ctx)) return;
		stopGoal(ctx, "blocked", "Goal stopped: provider error.");
	});
}
