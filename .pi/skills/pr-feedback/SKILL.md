---
name: pr-feedback
description: Use when the user needs to handle feedback on a pull request.
---

# PR feedback

Use this skill only for the pull-request-feedback stage explicitly requested by the user. Preserve earlier and later task instructions, and keep the current mode's restrictions. Recognize natural-language requests and explicit `/pr-feedback` or `/skill:pr-feedback` references.

Read the PR URL from the user's request, not prompt-template substitution. For a slash invocation, use the URL after the command. For an inline reference or natural-language request, extract the URL supplied with that request. Do not reinterpret earlier task instructions as feedback work.

Process one pull request in one pass. No loop. No state file. No watermark commits. No wait markers.

## Main-session rules

Main session orchestrates only.

Main session may:
- parse PR URL
- resolve a missing PR URL with the list calls in step 0 only
- invoke subagents
- run `git log`, `git push`, and other read-only git checks
- aggregate results
- print final operator report

Main session must not:
- make forge calls through `gh`, `bkt`, APIs, or MCP for PR fetch, diff, comments, replies, or thread resolution outside the step 0 PR lookup
- improvise fallback workflows if subagents fail
- create empty commits
- create resumable state
- emit `[ai-review]`, `[WAIT:review ...]`, or goal markers

## Flow

### 0. Resolve PR URL

If the request holds a PR URL, use it and continue to step 1.

Else resolve from the current branch:

1. Get the branch from `git branch --show-current`. Fail on detached or empty.
2. Pick the remote from the branch upstream, else `origin`. Fail if it is missing.
3. Read fetch and push URLs. Require the same repo and a host allowed by the matching open-pr skill (`github.com`; `bitbucket.org` or `ssh.bitbucket.org`). Parse owner and repo, or workspace and repo, strip one trailing `.git`, reusing the `github-open-pr` and `bitbucket-open-pr` URL rules. Head is the branch name.
4. Look up the open PR for that head:
   - GitHub: run the complete `gh api --method GET "repos/$owner/$repo/pulls" -f state=open -f head="$owner:$head" -f per_page=100 --paginate` lookup from `github-open-pr`, filtering exact source repository and branch locally.
   - Bitbucket: run `bkt pr list --workspace "$workspace" --repo "$repo" --limit 0 --state OPEN --json` and follow the exact source branch/repository and destination repository filtering in `bitbucket-open-pr`.
   - Use only the matching CLI through `bash`, not forge MCP. Require successful, complete JSON results. Failed or incomplete lookups are errors, never zero matches. If the required CLI is missing or incompatible, report that the Pi sandbox must be rebuilt after the updated base image publishes. No MCP fallback.
5. One match means use its URL. Zero matches means fail with no open PR for this branch. Several matches means fail listing the candidate URLs. The user re-runs with an explicit URL in those cases.

### 1. Parse and validate PR URL

Parse the resolved URL from step 0 into:
- `forge`: `github` or `bitbucket`
- `owner` or workspace
- `repo`
- `pullNumber`

Supported forms:
- GitHub: `https://github.com/<owner>/<repo>/pull/<number>`
- Bitbucket Cloud: `https://bitbucket.org/<workspace>/<repo>/pull-requests/<number>`

If the URL is invalid or the forge is unsupported, fail immediately with the exact reason.

### 2. Run analyzer

Call:

```text
Agent({
  subagent_type: "pr-feedback-analyzer",
  prompt: "Analyze PR URL: <resolved PR URL from step 0>. Parse and fetch PR state. Return pullRequest, ciStatus, reviewerSummaryStatus, reviewerSummaryAt, and actionableItems with exact reply and resolution routing for every actionable item.",
  description: "Analyze PR feedback",
  run_in_background: false
})
```

Treat analyzer output as the source of truth. If the analyzer fails or omits required top-level fields, fail immediately with the exact error.

### 3. No-op exit

If `actionableItems` is empty:
- print a compact no-op report
- include PR URL
- include CI status
- include reviewer summary status and time
- `pushed: no`
- exit cleanly

### 4. Process each actionable item

For each `actionableItems[]` entry, in order:

#### a. Reviewer

Call:

```text
Agent({
  subagent_type: "pr-feedback-reviewer",
  prompt: "PR URL: <actual prUrl>\nPR metadata: <serialized pullRequest JSON>\nFeedback item: <serialized item JSON>",
  description: "Review one feedback item",
  run_in_background: false
})
```

Reviewer must return exact fields:
- `Decision`
- `Disposition`
- `Rationale`
- `Suggested Action`
- `Reply Text`
- `Validation`
- `Confidence`

If the reviewer fails for one item:
- record item failure
- continue to the next item
- do not call the worker for that item

#### b. Worker

Call:

```text
Agent({
  subagent_type: "pr-feedback-worker",
  prompt: "PR URL: <actual prUrl>\nPR metadata: <serialized pullRequest JSON>\nFeedback item: <serialized item JSON>\n\nReviewer recommendation:\n<full reviewer block>",
  description: "Execute one feedback decision",
  run_in_background: false
})
```

The worker must:
- execute the smallest valid action for the item
- post the exact PR reply for the item
- commit only if a real diff exists
- return reply target, reply posted status, reply status, confirmed reply ID for thread replies, commit SHA, files changed, and validation
- never resolve a thread in this step

Keep each result and its original reviewer recommendation in memory for the resolution step.

If the worker fails for one item:
- record item failure
- continue to the next item

### 5. Push once

After all items, skip the push if no real item commits were created. Otherwise, verify the current branch and the single URL from `git remote get-url --push --all origin` match the analyzer's `headBranch` and `headRepository` on the PR's forge. Verify which item commits are ancestors of `HEAD` before pushing. If the destination cannot be verified, report why and do not push to it.

```bash
BRANCH=$(git rev-parse --abbrev-ref HEAD)
git log --oneline @{upstream}..HEAD 2>/dev/null || git log --oneline origin/HEAD..HEAD 2>/dev/null || true
git push --set-upstream origin "refs/heads/$BRANCH:refs/heads/$BRANCH"
```

Push once only. A nonzero or unconfirmed result is not a successful push. Report the exact failure and do not retry or create synthetic commits.

### 6. Resolve addressed threads

After the push decision, use the existing worker in `Mode: resolve-only`. Eligibility requires a confirmed reply and a successful item result matching the original decision:
- A `fix` requires passing validation, a real commit, and a successful push that included that commit on the PR head.
- A `reply` must be fully answered with `Disposition: addressed`; no push is required, even if a push for other items failed.
- Clarifications, declines, blocked or failed items, items needing author action, and failed or unconfirmed replies are ineligible.

Only GitHub `review-comment` and Bitbucket Cloud comment threads support resolution. Group by GraphQL `threadId` on GitHub and `rootCommentId` on Bitbucket, never by reply ID. If several items target the same thread, resolve it once only if all those items are eligible.

Invoke `pr-feedback-worker` for the last item in each eligible thread, with `Mode: resolve-only` on its own line before any item data. Send the actual PR metadata, item and exact routing, original reviewer recommendation, original worker result, and push result. Include the other confirmed reply IDs for that thread and explicitly confirm that each applicable commit was included in the push. Leave the thread open if the fresh read finds new unanswered feedback. If the call returns no usable result and a write might have occurred, report `unknown`. Continue with other threads on resolution failure. Only the worker reads or writes forge state in this step.

### 7. Final report

Print a compact operator rollup with:
- `PR URL`
- `CI Status`
- `Reviewer Summary Status`
- `Reviewer Summary At`
- `Pushed: yes|no|failed|unknown`
- counts for:
  - `fixed`
  - `replied`
  - `clarified`
  - `declined`
  - `failed`
- blocked items needing human action
- commit SHAs
- per-item table with columns:
  - `Key`
  - `Decision`
  - `Disposition`
  - `Files Changed`
  - `Reply Posted`
  - `Reply Target`
  - `Commit`
  - `Resolved`: `yes` for confirmed resolution or already resolved, `no` when left open, `n/a` for unsupported artifacts, `failed` or `unknown` for a failed or unconfirmed resolution attempt

Copy a shared thread's resolution result to its item rows. Keep resolution errors separate from reply, commit, and push outcomes, and include their exact failure text in the failure list.

## Required policy

Every actionable item must receive a PR reply.
- `fix` means reply with a change summary and validation
- `reply` means direct response
- `clarify` means a targeted question
- `decline` means a polite technical decline

A reply is mandatory. A code diff is optional.

## Decision counting

Count by reviewer decision unless the worker proves a different final action was necessary. Mark an item as failed if:
- reviewer output is missing required fields
- worker fails
- worker reports that the reply was not posted

## Minimalism rules

- Smallest valid action wins
- No batching multiple feedback items into one worker task
- No empty commits
- No background polling
- No backward-compatibility aliases inside this flow
- No giant execution trace unless something fails

## Final sanity checks

Before printing the final report, verify:
- every actionable item has a per-item result
- every successful item reports a reply target and reply status
- every `fix` item reports validation text
- push executed at most once
- every row reports `Resolved`, with `yes` only after worker confirmation for an eligible thread
- no fix was sent for resolution without passing validation, a confirmed reply, and confirmation its commit reached the PR head

If any of those checks fail, mark the affected item or push step as failed in the report.

## Failure handling

- Invalid URL means fail fast
- Unsupported forge means fail fast
- Analyzer failure means fail fast
- Per-item reviewer or worker failure means continue and report the exact failure
- Push failure means report the exact failure, do not retry, and do not resolve affected fix threads
- Resolution failure or uncertainty means report the exact error, do not retry the write, and continue resolving other eligible threads
- Never silently skip reply posting
- Never silently downgrade a failed fix to reply-only
- Never invent a forge MCP fallback, including inside workers

## Output shape

Use this shape:

```text
# PR Feedback Report

PR URL: ...
CI Status: ...
Reviewer Summary Status: ...
Reviewer Summary At: ...
Pushed: ...

Counts:
- Fixed: ...
- Replied: ...
- Clarified: ...
- Declined: ...
- Failed: ...

Blocked Items Needing Human Action:
- ...

Commit SHAs:
- ...

| Key | Decision | Disposition | Files Changed | Reply Posted | Reply Target | Commit | Resolved |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ... | ... | ... | ... | ... | ... | ... | ... |

Failures:
- <only when present>
```

If there are no actionable items, print the same report with zero counts and an empty table.

Do not print any extra footer markers.

## Important

Use native `Agent` calls with `run_in_background: false`. Wait for each result before starting the next step or item. Do not batch dependent calls or use background polling. If a call is handed to the background, retrieve its full completed result with `get_subagent_result` before continuing. Do not use deleted review-loop agents or prompts. Use only `pr-feedback-analyzer`, `pr-feedback-reviewer`, and `pr-feedback-worker`.

If old names appear anywhere in scratch reasoning, ignore them. Use new names only.

## Note on task strings

When constructing subagent task strings, insert the actual serialized PR metadata and item payloads. Do not send placeholders literally.

## TODO discipline

Track orchestration progress with `todo` while running this command. Keep one item for analyze, one for per-item processing, and one for final push, resolution and report. Ensure todos are completed before exit.

## Git safety

Never run `git add *`. If the worker created commits, assume the worker staged only intended files. Main session only inspects commit state and runs the single push from step 5 when needed.

## Success definition

Success means:
- analyzer returned valid actionable items
- every actionable item was reviewed
- every actionable item received a confirmed signed reply
- any real commits were pushed once to the PR head
- eligible threads were confirmed resolved, or left open if new feedback arrived
- the final report shows reply, commit, push, and resolution outcomes
