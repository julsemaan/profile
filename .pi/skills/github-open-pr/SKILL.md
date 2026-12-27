---
name: github-open-pr
description: Open the current branch as a Github pull request. Use for natural-language requests or explicit /bitbucket-open-pr requests.
---

# Open GitHub pull request

Use this skill only for the GitHub pull-request-opening stage explicitly requested by the user. Preserve earlier implementation, testing, and commit instructions, and keep the current mode's restrictions. Recognize natural-language requests and explicit `/github-open-pr` or `/skill:github-open-pr` references.

Read arguments from the user's request, not prompt-template substitution. For a slash invocation, use the text after the command. For an inline reference or natural-language request, identify the arguments attached to that request. Accept only these modes:
- no argument: ready for review (`draft: false`)
- `draft`: draft pull request (`draft: true`)
- anything else: fail before doing any work

Open the current branch as one GitHub pull request.

Always print pull request links as full URLs, never as bare numbers like `PR #123`.

Use local Git commands and `gh` directly through `bash`. Do not use forge MCP, an adapter, or another forge. Require `gh` before starting. If missing or too old for the commands below, stop and ask for a Pi sandbox rebuild after the updated base image publishes. Never fall back to MCP. Keep preflight and forge reads read-only. Do not push, create, or otherwise mutate remote state until all preflight, duplicate-detection, issue-matching, and content-generation checks pass.

## Preflight

Run these checks before issue matching:

1. Commit changes if necessary. Do not push until the duplicate check and content preview succeed.
2. Require a named branch from `git branch --show-current`.
3. Select the push remote from the current branch's upstream when available; otherwise use `origin`. Fail if that remote does not exist.
4. Read both fetch and push URLs. Accept only standard GitHub.com URLs whose host is exactly `github.com`, including HTTPS and SSH forms such as:
   - `https://github.com/OWNER/REPO.git`
   - `git@github.com:OWNER/REPO.git`
   - `ssh://git@github.com/OWNER/REPO.git`

   Parse `owner` and `repo` from the repository URL, removing one trailing `.git`. Reject `bitbucket.org` explicitly. Reject every other host, including GitHub Enterprise hosts and `www.github.com`. Reject malformed URLs or URLs whose fetch and push repositories differ.
5. Detect the current remote default branch without changing local refs. Prefer `git ls-remote --symref <remote> HEAD`; fall back to `refs/remotes/<remote>/HEAD` only when the remote query does not return a branch. Fail if the default branch cannot be determined.
6. Fail if the current branch is the default branch.
7. Use the local `refs/remotes/<remote>/<base>` ref for comparisons. Fail with a clear instruction to fetch the base branch manually if it is unavailable; do not fetch automatically.
8. Fail when `git rev-list --count <base-ref>..HEAD` is zero. The branch must contain at least one commit not in the default branch.

After `owner`, `repo`, `base`, and `head` are known, check for an existing open pull request before continuing:

```bash
gh api --method GET "repos/$owner/$repo/pulls" \
  -f state=open -f head="$owner:$head" -f per_page=100 --paginate
```

Read every returned page and locally require exact `head.ref == head` and `head.repo.full_name == owner/repo`. Do not use a limited `gh pr list` or a search result as proof of absence. A nonzero exit, invalid JSON, or incomplete lookup is an error, never zero matches. Stop and report it before pushing or creating.

If any matching pull request exists, print its URL (and number/title when available) and stop. Do not search issues, push, or create another pull request.

## Find a matching issue

Inspect, without changing files or refs:

```bash
git log --format=%s <base-ref>..HEAD
git diff --stat <base-ref>...HEAD
git diff --name-status <base-ref>...HEAD
```

Use branch name, commit subjects, diff summary, and changed paths as matching evidence. Never paste secrets or an entire sensitive diff into a forge query.

1. Extract explicit references from the branch name and commit subjects first. Recognize `#123`, `OWNER/REPO#123`, and GitHub issue URLs. Only use a reference for this repository. Validate candidates with `gh api "repos/$owner/$repo/issues/$number"`. Exclude records with a `pull_request` field. Prefer one explicit open issue.
2. If no explicit issue is a strong match, search with `gh issue list --repo "$owner/$repo" --state open --search "$terms" --json number,title,body,state,url`, using concise terms from the branch, commit subjects, and change summary. This command is limited by default, so do not infer uniqueness from truncated results. Increase `--limit` or use a paginated issue API lookup when needed to assess competing candidates. A failed lookup is an error, not no match.
3. Select one issue only when evidence is strong: the issue clearly describes the change and no competing result is similarly plausible. Do not link an issue merely because a keyword matches.
4. If multiple issues are plausibly strong, use the `question` tool to ask the user which issue to link, with an option to link none. Continue only after the user chooses. If there is no strong match, omit issue linkage.

Record selected issue evidence for the preview. Do not add more than one automatic issue link. If an issue is selected, append exactly one `Fixes #<number>` line to the pull request body.

## Build and preview

Generate a concise title describing the primary change following the Conventional Commit standard. Generate a short Markdown body with:
- `## Summary` with up to three accurate bullets that describe the changes
- `## Impact` with bullet points if necessary that describes the impact, if any, of the changes in the PR
- the single `Fixes #<number>` line only when an issue was selected
- `Written by Julien's agent`

Show this complete preview, then proceed directly to creation:

```text
Repository: OWNER/REPO
Remote: REMOTE
Base: BASE
Head: HEAD
State: ready|draft
Issue: #NUMBER, TITLE, or none
Issue evidence: ...

Title: ...

Body:
...
```

After printing the preview, proceed directly to Create. Do not use the `question` tool for creation confirmation.

## Create

After the preview:

1. Push exactly once:

   ```bash
   git push -u <remote> HEAD
   ```

   If push fails, report the exact error and stop. Do not call the create tool or retry.
2. Repeat the complete paginated duplicate lookup above with the same exact source repository and branch filters. If one now exists, report its URL and stop. On lookup failure or incomplete results, stop without creating.
3. Create once, supplying every repository and branch explicitly to prevent implicit pushing or forking:

   ```bash
   gh pr create --repo "$owner/$repo" --base "$base" --head "$head" \
     --title "$title" --body-file "$body_file"
   ```

   Add `--draft` only in draft mode. Write the exact previewed body to `body_file`, preserving line breaks. Do not use interactive creation, `--fill`, or an implicit push. If creation fails or its outcome is uncertain, report the error and stop without retrying.

Report the created pull request URL, title, base/head, ready/draft state, and linked issue (or `none`). Report exact failure text if creation fails. Claim success only with a confirmed created PR URL.
