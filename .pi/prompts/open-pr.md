---
description: Open current branch as a pull request on GitHub or Bitbucket
argument-hint: "[draft|JIRA-KEY|JIRA-URL]"
mode: small-build
---

Open a pull request for the current branch. Preserve earlier task instructions and current mode restrictions.

First select the provider using read-only local Git commands:

1. Require a named branch from `git branch --show-current`.
2. Select the remote from the current branch's upstream when available; otherwise use `origin`. Stop if it does not exist.
3. Read its fetch and push URLs with `git remote get-url <remote>` and `git remote get-url --push <remote>`. Parse the actual hostname from HTTPS, SSH, or SCP-style Git URLs, not a substring of the URL.
4. Route only when both URLs identify the same provider and repository, ignoring one trailing `.git`:
   - `github.com`: read and follow the `github-open-pr` skill from Pi's available skills.
   - `bitbucket.org` or `ssh.bitbucket.org`: read and follow the `bitbucket-open-pr` skill from Pi's available skills. These two hosts identify the same provider.
   - Any other host, malformed URL, or mismatched repositories: stop and explain that this command supports GitHub.com and Bitbucket Cloud only, or report the mismatch. Never guess a provider.

Delegate all remaining preflight checks, argument validation, duplicate detection, content generation, push, and creation to the selected skill. This request authorizes its PR-opening stage. Do not invoke the other provider's tools or create or switch branches. Do not commit, push, or mutate remote state during provider detection.

Pass these arguments unchanged to the selected skill. GitHub accepts no argument or `draft`; Bitbucket accepts no argument or one Jira key or browse URL. Reject unsupported arguments under that skill's rules, rather than dropping or translating them.

```text
$@
```
