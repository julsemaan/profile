import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { createEditToolDefinition, withFileMutationQueue } from "@mariozechner/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const TMP_DIR = "julsemaan-tmp";
const ALLOWED_EXTENSIONS = new Set([".md", ".html"]);
const PATH_DESCRIPTION =
	"Path inside julsemaan-tmp/. Use nested/report.html, julsemaan-tmp/nested/report.html, ./julsemaan-tmp/nested/report.html, or an absolute path inside that directory. A leading @ is optional.";

const WriteTmpParams = Type.Object({
	path: Type.String({ description: PATH_DESCRIPTION }),
	content: Type.String({ description: "Full file contents to write" }),
});

const EditTmpParams = Type.Object({
	path: Type.String({ description: PATH_DESCRIPTION }),
	edits: Type.Array(
		Type.Object({
			oldText: Type.String({ description: "Exact text for one targeted replacement. Must be unique in the file." }),
			newText: Type.String({ description: "Replacement text for this targeted edit." }),
		}),
		{ description: "One or more targeted replacements, matched against the original file." },
	),
});

interface WriteTmpDetails {
	path: string;
	bytes: number;
	extension: string;
}

function resolveTmpTarget(rawPath: string, cwd: string) {
	const input = rawPath.replace(/^@/, "").replace(/^(?:\.\/+)+/, "");
	if (!input) {
		throw new Error("Error: empty path");
	}

	const baseDir = path.resolve(cwd, TMP_DIR);
	const resolved = path.resolve(input.startsWith(`${TMP_DIR}/`) ? cwd : baseDir, input);
	if (!resolved.startsWith(baseDir + path.sep)) {
		throw new Error("Error: path resolves outside julsemaan-tmp/");
	}

	const ext = path.extname(resolved).toLowerCase();
	if (!ALLOWED_EXTENSIONS.has(ext)) {
		throw new Error(`Error: extension "${ext}" not allowed. Use .md or .html.`);
	}

	const displayPath = path.relative(cwd, resolved).split(path.sep).join("/");
	return { displayPath, resolved, ext };
}

function renderTmpPath(rawPath: unknown, cwd: string): string {
	if (typeof rawPath !== "string" || !rawPath) return "?";
	try {
		return resolveTmpTarget(rawPath, cwd).displayPath;
	} catch {
		// Keep incomplete or invalid arguments visible without breaking the row.
		return rawPath;
	}
}

export default function writeTmpDocument(pi: ExtensionAPI) {
	pi.registerTool({
		name: "write_tmp_document",
		label: "Write Tmp Document",
		description: "Save .md or .html files into julsemaan-tmp/. Works in plan mode.",
		promptSnippet: "Save markdown/HTML documents to julsemaan-tmp/ directory",
		promptGuidelines: [
			"Use write_tmp_document when user wants plan/report/html/markdown saved to disk.",
			"Use write_tmp_document instead of built-in write for files under julsemaan-tmp/.",
			"Use write_tmp_document in plan mode when output must be persisted as .md or .html.",
		],
		parameters: WriteTmpParams,

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const { displayPath, resolved, ext } = resolveTmpTarget(params.path, ctx.cwd);

			await fs.mkdir(path.dirname(resolved), { recursive: true });

			const content = params.content;
			const bytes = Buffer.byteLength(content, "utf-8");

			await withFileMutationQueue(resolved, async () => {
				await fs.writeFile(resolved, content, { encoding: "utf-8" });
			});

			const details: WriteTmpDetails = { path: displayPath, bytes, extension: ext };

			return {
				content: [{ type: "text", text: `Saved ${displayPath} (${bytes} bytes)` }],
				details,
			};
		},

		renderCall(args, theme, ctx) {
			let text = theme.fg("toolTitle", theme.bold("write_tmp_document "));
			text += theme.fg("muted", renderTmpPath(args.path, ctx.cwd));
			return new Text(text, 0, 0);
		},

		renderResult(result, _options, theme) {
			const details = result.details as WriteTmpDetails | undefined;
			if (details) {
				return new Text(theme.fg("success", `Saved ${details.path} (${details.bytes} bytes)`), 0, 0);
			}
			const text = result.content[0];
			return new Text(text?.type === "text" ? text.text : "", 0, 0);
		},
	});

	pi.registerTool({
		name: "edit_tmp_document",
		label: "Edit Tmp Document",
		description:
			"Edit an existing .md or .html file under julsemaan-tmp/ using exact text replacement. Works in plan mode.",
		promptSnippet: "Make precise edits to existing markdown/HTML documents in julsemaan-tmp/",
		promptGuidelines: [
			"Use edit_tmp_document for targeted changes to an existing julsemaan-tmp document instead of rewriting it with write_tmp_document.",
			"Each edits[].oldText must match exactly and be unique; batch disjoint edits in one call.",
		],
		parameters: EditTmpParams,

		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const { resolved } = resolveTmpTarget(params.path, ctx.cwd);
			const editTool = createEditToolDefinition(ctx.cwd);
			// Pi normalizes Unicode spaces before decoding file URLs. Encode them to preserve the validated target.
			const editPath = /[^\S ]/u.test(resolved) ? pathToFileURL(resolved).href : resolved;
			return editTool.execute(toolCallId, { path: editPath, edits: params.edits }, signal, onUpdate, ctx);
		},

		renderCall(args, theme, ctx) {
			const count = Array.isArray(args.edits) ? args.edits.length : 0;
			let text = theme.fg("toolTitle", theme.bold("edit_tmp_document "));
			text += theme.fg("muted", renderTmpPath(args.path, ctx.cwd));
			if (count > 0) {
				text += theme.fg("muted", ` (${count} ${count === 1 ? "edit" : "edits"})`);
			}
			return new Text(text, 0, 0);
		},

		renderResult(result, _options, _theme) {
			const text = result.content[0];
			return new Text(text?.type === "text" ? text.text : "", 0, 0);
		},
	});
}
