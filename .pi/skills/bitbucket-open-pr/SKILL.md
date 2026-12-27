---
name: bitbucket-open-pr
description: Open the current branch as a Bitbucket pull request, optionally keyed to a Jira ticket. Use for natural-language requests or explicit /bitbucket-open-pr requests.
---

# Open Bitbucket pull request

Use this skill only for the Bitbucket pull-request-opening stage explicitly requested by the user. Preserve earlier implementation, testing, and commit instructions, and keep the current mode's restrictions. Recognize natural-language requests and explicit `/bitbucket-open-pr` or `/skill:bitbucket-open-pr` references.

Read arguments from the user's request, not prompt-template substitution. For a slash invocation, use the text after the command. For an inline reference or natural-language request, identify the arguments attached to that request.

The only accepted argument is an optional Jira ticket: nothing, a bare key such as `XY-1234`, or a Jira browse URL such as `https://WORKSPACE.atlassian.net/browse/XY-1234`. Extract one key matching `[A-Z][A-Z0-9]+-\d+` and keep it for the title. Fail before doing any work when the argument yields no matching key, yields more than one distinct key, or is anything else.

Open the current branch as one Bitbucket pull request.

Always print pull request links as full URLs, never as bare numbers like `PR #123`.

Use local Git commands and avivsinai/bitbucket-cli's `bkt` directly through `bash`. Do not use forge MCP, an adapter, `gh`, or another forge. Require `bkt` before starting. If missing or incompatible, stop and ask for a Pi sandbox rebuild after the updated base image publishes. Never fall back to MCP. Use the wrapper-provided authentication environment, never print credentials or run interactive login. Keep preflight and forge reads read-only. Do not push, create, or otherwise mutate remote state until all checks pass. There is no preview or confirmation step. Push and create happen immediately after preflight.

## Preflight

Run these checks before duplicate detection:

1. Commit changes if necessary. Do not push until the duplicate check succeeds.
2. Require a named branch from `git branch --show-current`.
3. Never create or switch branches. Work only on the current branch.
4. Select the push remote from the current branch's upstream when available; otherwise use `origin`. Fail if that remote does not exist.
5. Read both fetch and push URLs. Accept only standard Bitbucket.org URLs whose host is `bitbucket.org` or `ssh.bitbucket.org`, including HTTPS and SSH forms such as:
   - `https://bitbucket.org/WORKSPACE/REPO.git`
   - `git@bitbucket.org:WORKSPACE/REPO.git`
   - `ssh://git@bitbucket.org/WORKSPACE/REPO.git`
   - `git@ssh.bitbucket.org:WORKSPACE/REPO.git`
   - `ssh://git@ssh.bitbucket.org:443/WORKSPACE/REPO.git`

   Parse `workspace` and `repo` from the repository URL, removing one trailing `.git`. Reject every other host, including Bitbucket Server instances. Reject malformed URLs or URLs whose fetch and push repositories differ.
6. Detect the current remote default branch without changing local refs. Prefer `git ls-remote --symref <remote> HEAD`; fall back to `refs/remotes/<remote>/HEAD` only when the remote query does not return a branch. Fail if the default branch cannot be determined.
7. Fail if the current branch is the default branch.
8. Use the local `refs/remotes/<remote>/<base>` ref for comparisons. Fail with a clear instruction to fetch the base branch manually if it is unavailable; do not fetch automatically.
9. Fail when `git rev-list --count <base-ref>..HEAD` is zero. The branch must contain at least one commit not in the default branch.

## Prevent duplicate PRs

After `workspace`, `repo`, `base`, and `head` are known, list all open PRs for the explicit repository:

```bash
bkt pr list --workspace "$workspace" --repo "$repo" --limit 0 --state OPEN --json
```

`--limit 0` requests every page. Validate the JSON wrapper's `workspace` and `repo`, then inspect every entry in its `pull_requests` array. Filter the Cloud records locally by exact `source.branch.name == head` and `source.repository.full_name == workspace/repo`, checking destination repository identity too. Do not match a fork's same-named branch. Require successful exit, valid complete JSON, and known source repository identity before concluding no matches. Stop on any lookup failure or incomplete result and report the exact error. An unavailable command is a blocker, not an empty result. This pre-push duplicate check must succeed; never treat a failed request as no matches.

If any matching pull request exists, print its URL (and title when available) and stop. Continue toward push only after a successful duplicate check. Do not push or create another pull request.

## Generate PR content

Inspect the current branch against the remote default branch:

```bash
git log --format=%s <base-ref>..HEAD
git diff --stat <base-ref>...HEAD
git diff --name-status <base-ref>...HEAD
```

Use commit subjects, diff summary, and changed paths to generate:

- A concise title describing the primary change following the Conventional Commit standard. Prefix it with the Jira key when one was supplied, as in `XY-1234: feat(auth): rotate tokens`. With no key, use the commit title alone.
- A Markdown description containing:
  - `## Summary` with up to three accurate bullets that describe the changes
  - `## Impact` with bullet points if necessary that describes the impact, if any, of the changes in the PR
  - `Written by Julien's agent`

The key in the title is the only Jira linkage. Bitbucket builds the issue link from it, so do not search for issues or add links and references to the description.

## Push and create

There is no preview, confirmation, or `question` call. Proceed directly:

1. Push exactly once:

   ```bash
   git push -u <remote> HEAD
   ```

   If push fails, report the exact error and stop. Do not call the create tool or retry.
2. Repeat the same complete CLI duplicate lookup after pushing. If a match exists, report its URL and stop. On any lookup failure, report the exact error and stop. Create only after a successful, complete post-push duplicate check.
3. Create exactly once with explicit repository and branch targeting:

   ```bash
   bkt pr create --workspace "$workspace" --repo "$repo" \
     --source "$head" --target "$base" --title "$title" \
     --description "$body" --json
   ```

   Preserve the exact generated description and line breaks in the quoted argument. Do not retry a failed or uncertain create. Report success only when the returned record confirms the PR and URL.

## Report result

Print the created pull request URL, title, workspace/repository, source branch, target branch, and the Jira key or `none`. Report exact CLI or Git error text on failure, without credentials.
