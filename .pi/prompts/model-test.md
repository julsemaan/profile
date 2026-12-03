# Model Alias Test

Test that custom/large and custom/medium model aliases resolve correctly through the native Agent tool.

## Invocation
Trigger with: `/model-test <optional-task-text>`

## Workflow
1. Find `model-test-orchestrator` in the current `<subagents>` routing instructions. If its profile is unresolved or routing is absent, do not spawn it. Report UNVERIFIED and request a configured profile. Never pass `custom/*` aliases as model IDs.
2. Call `Agent` with:
   - `subagent_type`: "model-test-orchestrator"
   - `prompt`: the user-provided text or "default test task" if empty
   - `description`: "Test model profile aliases"
   - `model`: the orchestrator's advertised concrete provider/model ID
   - `thinking`: the orchestrator's advertised thinking level, omitted only when routing says native default
   - `run_in_background`: false
3. Wait for completion and capture the full structured report from the orchestrator. If handed to the background, use `get_subagent_result` to retrieve its full completed result before continuing.
4. Present the full orchestrator report verbatim, including every line of the child's output. Do not summarize or shorten either report.
5. Compare expected routing for parent `custom/large` and child `custom/medium` against observed runtime model and thinking. Cite runtime metadata or session evidence, not aliases, requested parameters, settings, or unsupported agent self-reports. Missing evidence means UNVERIFIED. PASS requires matching runtime evidence for both agents. A tool error or observed mismatch means FAIL. If native default thinking is unspecified, say so rather than claiming a thinking match. Report discrepancies without trying to fix them.

## Edge Cases
- If Agent returns an error: report the error and mark test as FAILED
- If model aliases have been remapped via `/large-model` or `/medium-model`, use the current advertised routing as expectations, not as proof of actual runtime values.
