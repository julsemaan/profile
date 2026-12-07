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

Use only local Git commands and the Bitbucket MCP tools. Do not use `gh`, GitHub MCP, or any other forge. Keep preflight and all MCP reads read-only. Do not push, create, or otherwise mutate remote state until all checks pass. There is no preview or confirmation step. Push and create happen immediately after preflight.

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

After `workspace`, `repo`, `base`, and `head` are known, use server `bitbucket` v2 `discover` with `{query: "listBitbucketRepoPullRequests"}`. Inspect its returned input schema, then call `executeRead` with `name` and schema-derived `inputs`. Use optional wrapper fields such as `cloudId` only as required by returned schemas. Never guess operation parameter names.

List open PRs for the exact repository and source branch. Use schema-supported filters or filter returned records locally, following pagination until the lookup is complete. Stop on discovery, schema, or read failure and report the exact error. An unavailable operation is a blocker, not an empty result. Do not use `?tools=all` as a workaround. This pre-push duplicate check must succeed; never treat a failed request as no matches.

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

The key in the title is the only Jira linkage. Bitbucket builds the issue link from it, so do not search for issues or add links and references to the description.

## Push and create

There is no preview, confirmation, or `question` call. Proceed directly:

1. Push exactly once:

   ```bash
   git push -u <remote> HEAD
   ```

   If push fails, report the exact error and stop. Do not call the create tool or retry.
2. Repeat the same schema-verified duplicate lookup after pushing. If a match exists, report its URL and stop. On any lookup failure, report the exact error and stop. Create only after a successful, complete post-push duplicate check.
3. Discover `createBitbucketRepoPullRequest` and inspect its returned input schema. Use `executeWrite` with the discovered `name` and schema-derived `inputs` for the exact workspace/repository, generated title and description, source `head`, and target `base`. Stop if the schema cannot express these requirements. Do not retry a failed or uncertain create.

## Report result

Print the created pull request URL, title, workspace/repository, source branch, target branch, and the Jira key or `none`. Report exact Bitbucket MCP or Git error text on failure.
