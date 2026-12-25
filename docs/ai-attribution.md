# AI attribution check

Commits that reach `main` credit people, not tools. GitHub counts every author
and `Co-authored-by` address on `main` as a contributor, and removing one later
means rewriting public history. This is therefore checked before merging.

AI-assisted work is welcome. Nobody has to hide it: a PR description may say so
in the author's own words.

## What it finds

`scripts/ai-attribution.mjs` looks at each commit's author and message and at the
PR description. It reports:

- `Co-authored-by`, `Co-developed-by`, `Signed-off-by`, `Assisted-by` and
  `Generated-by` lines that name an AI tool or a `[bot]` account;
- lines that are only an advertisement, such as "Generated with Claude Code";
- `Claude-Session` and `Codex-Session` lines;
- commits whose author is an AI tool or a `[bot]` account.

Tools are recognized by their address or account. A name alone counts only when
no person could have it, so a contributor called Claude is not affected. Code
blocks in the PR description are ignored. To recognize another tool, extend the
lists at the top of the script and add a case to `scripts/test-ai-attribution.mjs`.

## On your computer

`npm run hooks:install` adds a `commit-msg` hook to the clone and all its
worktrees. It removes those lines from each new commit message and leaves the
rest alone. It does not replace a `commit-msg` hook it did not install. Run it
again to update it. `git commit --no-verify` skips it.

## On pull requests

`ai-attribution.yml` publishes **No AI attribution** on the PR's latest commit. If
it finds something, it comments once with the affected commits, the lines and the
commands to correct them, and updates that comment as the PR changes. It never
edits commits or pushes to a contributor's branch: that would rewrite their
history and, with the workflow token, leave the new commits without CI. Drafts get
the check but no comment.

The workflow loads its script only from the default branch, runs no code from the
PR, and can write only commit statuses and comments.

## Activation

1. Merge the workflow. The push to `main` checks the PRs already open.
2. Add **No AI attribution**, supplied by **GitHub Actions**, to the required checks
   of the default branch ruleset. Doing it earlier would leave every PR waiting for
   a check that cannot run yet. `.github/rulesets/cla-main.json` documents the
   required checks; changing that file does not update GitHub.

`workflow_dispatch` checks every open PR again.

```sh
node --test scripts/test-ai-attribution.mjs
```
