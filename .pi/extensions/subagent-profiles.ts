import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, parseFrontmatter, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Agent = { name: string; description: string; profile_model?: string; thinking?: string };
type ModelConfig = { model: string; thinkingLevel?: string };
const thinkingLevels = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);

function discoverAgents(cwd: string): Agent[] {
 const agents = new Map<string, Agent>();
 for (const dir of [join(getAgentDir(), "agents"), join(cwd, ".agents", "agents"), join(cwd, ".pi", "agents")]) {
  let files: string[];
  try { files = readdirSync(dir).sort(); } catch { continue; }
  for (const file of files) {
   if (!file.endsWith(".md")) continue;
   try {
    const { frontmatter } = parseFrontmatter<Agent & { enabled?: boolean }>(readFileSync(join(dir, file), "utf8"));
    const name = typeof frontmatter.name === "string" ? frontmatter.name.trim() || file.slice(0, -3) : file.slice(0, -3);
    if (frontmatter.enabled === false) agents.delete(name);
    else agents.set(name, { ...frontmatter, name, description: typeof frontmatter.description === "string" ? frontmatter.description : name });
   } catch { /* Ignore unreadable agent files, like the upstream registry. */ }
  }
 }
 return [...agents.values()];
}

export default function (pi: ExtensionAPI) {
 let models: Record<string, ModelConfig> = {};
 pi.events.on("build-plan:model-config", (data) => {
  if (!data || typeof data !== "object") return;
  models = {};
  for (const [alias, config] of Object.entries(data)) {
   if (config && typeof config === "object" && typeof config.model === "string") {
    models[alias] = { model: config.model, thinkingLevel: thinkingLevels.has(config.thinkingLevel) ? config.thinkingLevel : undefined };
   }
  }
 });

 pi.on("before_agent_start", (event, ctx) => {
  // Children have a fresh event bus and inherit the parent's resolved section.
  if (!Object.keys(models).length) return;
  const agents = discoverAgents(ctx.cwd);
  if (!agents.length) {
   delete event.systemPromptOptions.sections.subagents;
   return;
  }
  event.systemPromptOptions.sections.subagents = [
   "Use the native Agent tool with an exact subagent_type from this list. Pass the advertised model and thinking explicitly when starting an agent. Never pass custom/* aliases as model IDs. Do not call agents with unresolved profile models; request a configured profile first. Agents without profile_model use their native defaults. Resume existing agents without changing their model or thinking.",
   ...agents.map(agent => {
    if (!agent.profile_model) return `- ${agent.name}: ${agent.description}`;
    const config = models[agent.profile_model];
    const thinking = thinkingLevels.has(agent.thinking ?? "") ? agent.thinking : config?.thinkingLevel;
    return `- ${agent.name}: ${agent.description} [profile_model: ${agent.profile_model}; ${config ? `model: ${config.model}${thinking ? `, thinking: ${thinking}` : "; thinking: native default"}` : "unresolved"}]`;
   }),
  ].join("\n");
 });

}
