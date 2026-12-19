# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues in **`erikfors/herdr-app`** (the fork). Use the `gh` CLI for all operations.

## Target repo and no-tagging rule

- This clone's only remote is `origin` (`erikfors/herdr-app`), but `gh` can still resolve a fork's default repo to its parent `herdrdev/herdr-app`, so never rely on it.
- Pass `--repo erikfors/herdr-app` to every `gh issue`, `gh pr`, and `gh label` command, and write `repos/erikfors/herdr-app/...` in every `gh api` path (never `{owner}/{repo}`).
- Never file, comment, label, or open PRs on `herdrdev/herdr-app`.
- **No tagging.** In issues, PRs, comments, and commit messages pushed to the fork, never @mention upstream maintainers or contributors, and never reference upstream issues or PRs (`herdrdev/herdr-app#<n>` or their URLs). Both notify people in the main repo. Describe upstream context in plain words instead.

## Conventions

- **Create an issue**: `gh issue create --repo erikfors/herdr-app --title "..." --body-file <file>`. Write multi-line bodies to a file first.
- **Read an issue**: `gh issue view <number> --repo erikfors/herdr-app --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --repo erikfors/herdr-app --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --repo erikfors/herdr-app --parent <parent> ...`, or `gh issue edit <parent> --repo erikfors/herdr-app --add-sub-issue <child>` afterwards. Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Blocking**: GitHub's **native issue dependencies**. Add an edge with `gh issue create --repo erikfors/herdr-app --blocked-by <n>,<n> ...` or `gh issue edit <child> --repo erikfors/herdr-app --add-blocked-by <blocker>`. Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `gh api repos/erikfors/herdr-app/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; 0 means startable).
- **Comment on an issue**: `gh issue comment <number> --repo erikfors/herdr-app --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --repo erikfors/herdr-app --add-label "..."` / `--remove-label "..."`
- **Close**: post the explanation with `gh issue comment <number> --repo erikfors/herdr-app --body "..."`, then `gh issue close <number> --repo erikfors/herdr-app`. On an already-closed issue, `gh issue close --comment` drops the comment and still exits 0.

A bare `#<n>` in this repo's issues means an `erikfors/herdr-app` issue or PR.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents with `--repo erikfors/herdr-app`:

- **Read a PR**: `gh pr view <number> --repo erikfors/herdr-app`, then `--comments`, and `gh pr diff <number> --repo erikfors/herdr-app` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/erikfors/herdr-app/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`, each with `--repo erikfors/herdr-app`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42 --repo erikfors/herdr-app` and fall back to `gh issue view 42 --repo erikfors/herdr-app`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue in `erikfors/herdr-app`.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --repo erikfors/herdr-app --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue. Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: list the map's open sub-issues with no assignee and no open blocker, in map order; the first wins. `gh api --paginate repos/erikfors/herdr-app/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`.
- **Claim**: `gh issue edit <n> --repo erikfors/herdr-app --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> --repo erikfors/herdr-app --body "<answer>"`, then `gh issue close <n> --repo erikfors/herdr-app`, then add a context pointer (gist + link) under the map's `## Decisions so far` heading.
