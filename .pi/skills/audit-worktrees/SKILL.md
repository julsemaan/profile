---
name: audit-worktrees
description: Identify worktrees whose work has already merged into the default branch. Use when reviewing worktrees for cleanup.
---

# Audit worktrees

- Load the `gwt` skill and list all worktrees with `gwt list`.
- Identify the default branch and fetch its latest remote ref. Report if freshness cannot be verified.
- Inspect each worktree's branch, commits, and uncommitted or untracked files.
- Check merge ancestry. For squash or rebase merges, inspect patch equivalence, diffs, or PR merge evidence. Missing ancestry alone does not mean unmerged.
- Report each path and branch as a cleanup candidate, keep, or uncertain, with brief evidence. Dirty or inaccessible worktrees are never cleanup candidates.
- Only recommend cleanup when all committed work is accounted for. Preserve the main and current worktrees.
- Do not remove worktrees, delete branches, or change working files.
