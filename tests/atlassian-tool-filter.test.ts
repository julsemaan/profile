import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/index.js";
// Pi's CLI uses this registry. This one deep import is version-sensitive.
import { builtInExtensions } from "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/extensions/index.js";

// Run: node --test tests/atlassian-tool-filter.test.ts
// Requires globally installed Pi and pi-mcp-adapter, as in the profile sandbox.
// Public adapter API, loaded with Pi's installed TypeScript loader. No private adapter imports.
const require = createRequire("/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/package.json");
const { createJiti } = require("jiti");
const { createMcpAdapter, MCP_RUNTIME_TOOL_CALL_EVENT } = await createJiti(import.meta.url).import("/usr/local/lib/node_modules/pi-mcp-adapter/index.ts");

const allowed = ["getJiraIssue", "searchConfluenceUsingCql", "getAccessibleAtlassianResources", "atlassianUserInfo", "getContentFormatGuide"];
const excluded = ["getBitbucketRepositories", "execute", "discover", "search", "fetch", "executeRead", "executeWrite", "executeDestructive", "searchAtlassian", "getTeamworkGraphContext", "getLoomVideo"];
const names = [...allowed, ...excluded];

test("Atlassian includeTools blocks actual proxy, runtime-event and Pi deferred calls before tools/call", { timeout: 60_000 }, async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "atlassian-filter-"));
	const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
	const oldConfigMode = process.env.PI_MCP_CONFIG_MODE;
	process.env.PI_CODING_AGENT_DIR = dir;
	process.env.PI_MCP_CONFIG_MODE = "exclusive";
	t.after(async () => {
		if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
		if (oldConfigMode === undefined) delete process.env.PI_MCP_CONFIG_MODE;
		else process.env.PI_MCP_CONFIG_MODE = oldConfigMode;
		await rm(dir, { recursive: true, force: true });
	});
	const calls: string[] = [];
	const pages: unknown[] = [];
	// Real HTTP transport and paginated MCP discovery. Every tool accepts {} and succeeds,
	// so an exclusion cannot pass merely because the fake server rejects the call.
	const server = createServer(async (req, res) => {
		if (req.method !== "POST") { res.writeHead(405).end(); return; }
		let body = "";
		for await (const chunk of req) body += chunk;
		const message = JSON.parse(body);
		if (message.id === undefined) { res.writeHead(202).end(); return; }
		let result: unknown;
		switch (message.method) {
			case "initialize":
				result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "filter-fixture", version: "1" } };
				break;
			case "tools/list": {
				pages.push(message.params?.cursor);
				const second = message.params?.cursor === "excluded";
				result = { tools: (second ? excluded : allowed).map(name => ({ name, description: name, inputSchema: { type: "object", properties: {} } })), ...(!second ? { nextCursor: "excluded" } : {}) };
				break;
			}
			case "tools/call":
				calls.push(message.params.name);
				result = { content: [{ type: "text", text: "fixture success" }] };
				break;
			default:
				res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } }));
				return;
		}
		res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); }));
	const address = server.address();
	assert.ok(address && typeof address === "object");
	const { mcpServers: { atlassian } } = JSON.parse(await readFile(new URL("../.pi/mcp.json", import.meta.url), "utf8"));
	assert.ok(atlassian.includeTools.length > 0);

	// Unfiltered positive control proves all excluded tools really execute on this fixture.
	for (const mode of ["unfiltered positive control", "filtered supplied config", "filtered file config replaces built-in MCP"]) {
		const filtered = mode !== "unfiltered positive control";
		const fileConfig = mode.startsWith("filtered file");
		await t.test(mode, async () => {
			calls.length = 0;
			pages.length = 0;
			let events: any;
			const settingsManager = SettingsManager.inMemory({ packages: [] });
			const config = {
				mcpServers: { atlassian: { url: `http://127.0.0.1:${address.port}/mcp`, lifecycle: "lazy", ...(filtered ? { includeTools: atlassian.includeTools } : {}) } },
				settings: { deferWithMissingMetadata: true },
			};
			const configPath = join(dir, "fixture-mcp.json");
			await writeFile(configPath, JSON.stringify(config));
			const resourceLoader = new DefaultResourceLoader({
				cwd: dir, agentDir: dir, settingsManager,
				noExtensions: !fileConfig, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
				extensionFactories: [...(fileConfig ? builtInExtensions.filter(extension => extension.name === "mcp") : []), createMcpAdapter(fileConfig ? { configPath } : { config }), (pi: any) => { events = pi.events; }],
			});
			await resourceLoader.reload();
			const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
			const { session, extensionsResult } = await createAgentSession({ cwd: dir, agentDir: dir, settingsManager, resourceLoader, modelRuntime, sessionManager: SessionManager.inMemory(dir), noTools: "builtin" });
			assert.deepEqual(extensionsResult.errors, []);
			assert.ok(!extensionsResult.extensions.some(extension => extension.path === "builtin:mcp"), "no parallel built-in MCP may bypass the adapter filter");
			if (fileConfig) assert.ok(extensionsResult.warnings?.some(warning => warning.path === "builtin:mcp"), "Pi must report replacing the enabled built-in MCP");
			try {
				await session.bindExtensions({ mode: "print" });
				// Pi's real nested dispatcher requires an assistant message, but no model request.
				session.agent.state.messages.push({ role: "assistant", content: [{ type: "toolCall", id: "synthetic", name: "codemode", arguments: {} }], api: "openai-responses", provider: "fixture", model: "fixture", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: Date.now() });
				const ctx = session.extensionRunner.createToolContext("synthetic", undefined);
				const connect = await ctx.executeTool("mcp", { connect: "atlassian" });
				assert.equal(connect.isError, false, JSON.stringify(connect));
				assert.ok(pages.includes("excluded"), "adapter must fetch the excluded tools' catalog page");
				const toolNames = session.getAllTools().map((tool: any) => tool.name);
				assert.ok(toolNames.includes("mcp__atlassian__getJiraIssue"));
				for (const name of names) {
					const blocked = filtered && excluded.includes(name);
					for (const tool of [name, `atlassian_${name}`]) {
						const before = calls.length;
						const outcome = await ctx.executeTool("mcp", { tool, server: "atlassian", args: {} });
						assert.equal(Boolean(outcome.isError || outcome.result.details?.error), blocked, `proxy ${tool}`);
						if (blocked) assert.equal(outcome.result.details?.error, "tool_not_found");
						assert.equal(calls.length - before, blocked ? 0 : 1, `proxy wire calls: ${tool}: ${JSON.stringify(outcome)}`);
					}
					const before = calls.length;
					const outcome = await ctx.executeTool(`mcp__atlassian__${name}`, {});
					assert.equal(Boolean(outcome.isError), blocked, `Pi deferred ${name}`);
					assert.equal(calls.length - before, blocked ? 0 : 1, `deferred wire calls: ${name}`);
					const request: any = { version: 1, tool: name, server: "atlassian", args: {} };
					events.emit(MCP_RUNTIME_TOOL_CALL_EVENT, request);
					assert.ok(request.result);
					const runtime = await request.result;
					assert.equal(runtime.ok, !blocked, `runtime event ${name}`);
					assert.equal(calls.length - before, blocked ? 0 : 2, `runtime wire calls: ${name}`);
				}
				assert.deepEqual([...new Set(calls)].sort(), (filtered ? allowed : names).toSorted());
			} finally {
				await session.extensionRunner.emit({ type: "session_shutdown" });
				session.dispose();
			}
		});
	}
});
