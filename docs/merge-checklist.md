# Check a PR before a squash merge

Use this checklist yourself or give Pstack the same task. Return the report
locally. A pass means the evidence is current. Only Erik can approve a
squash merge. This check never authorizes a push, publication, approval,
merge, install, or restart.

## Identify the change

- [ ] Read the issue, PR, and review discussions. List the intended changes
  and the regression assertions that must survive. Use the original review
  as a reference if the author split, rebased, or squashed the work.
- [ ] Verify that `origin` points to `erikfors/herdr-app`. In PowerShell,
  replace `124` with the PR number. Record the URL and both full commit IDs.

```powershell
git remote get-url origin
$number = 124
$fields = 'url,state,isDraft,baseRefName,baseRefOid,headRefOid,mergeable,mergeStateStatus,reviewDecision'
$pr = gh pr view $number --json $fields --repo erikfors/herdr-app | ConvertFrom-Json
$pr
$base = $pr.baseRefOid
$head = $pr.headRefOid
git ls-remote origin refs/heads/master "refs/pull/$number/head"
```

- [ ] Require an open, non-draft PR into `master`. Match `baseRefOid` and
  `headRefOid` to the two remote refs. If GitHub reports `UNKNOWN`, repeat
  the reads every 5 seconds for up to 30 seconds. Stop if the state stays
  unknown, the refs disagree, or GitHub reports a conflict or block.
- [ ] Use a local branch at the exact PR head. Check it with
  `git rev-parse --verify 'refs/heads/<branch>'`. If you lack the commits or a trusted
  checkout, report what's missing. Don't switch someone else's branch.

## Inspect what would land

Read the reviewed patch first. Stop if `git merge-tree` exits nonzero,
even if it prints a tree ID.

```powershell
git --no-pager diff "$base...$head"
$tree = git merge-tree --write-tree $base $head
if ($LASTEXITCODE) { throw 'No clean merge tree' }
git --no-pager diff $base $tree
```

- [ ] Record `$tree`. Compare the second diff with the reviewed patch.
  Account for every difference, including changes already on `master`.
- [ ] Read the resulting files with `git show "${tree}:path/to/file"`.
  Find the fix, its callers, the specific regression assertion, and how
  the suite runs it. A matching test name or patch ID alone is not proof.

## Check the evidence

Use existing results or run the [repository checks](../README.md#build-from-source)
in a clean, trusted checkout. Don't run unreviewed code.

- [ ] Copy the passing `just test` summary for the exact head. Resolve its
  short ID with `git rev-parse --verify '<id>^{commit}'`. Reject results with
  uncommitted changes.
- [ ] Require `just preflight <branch>` to exit zero with `preflight: passed`.
  Match its base, head, and tree to the three recorded IDs. Keep the check
  summary. Its temporary merge commit is not the PR head.
- [ ] For changes under `mobile`, run `npm test` in `mobile` on the proposed
  tree. Report the result and tree ID separately. `just test` does not cover it.
  PC-only changes don't require an Android emulator.
- [ ] For a bug fix, record the same action failing before and passing after
  on the affected path. Name the regression test. For launcher changes,
  check shipped presets and supported custom wrappers separately. A shipped
  preset cannot prove a configured Pstack wrapper works. Compare what each
  launcher starts with the reported program and the resulting chat title
  after reload. Use synthetic data, isolated profiles, and a fresh core
  session. Require permission for real model use. Omit personal paths,
  prompts, chat content, and credentials.
- [ ] Recheck the PR, both remote refs, the reviewed patch, and the merge
  tree immediately before reporting. Check review threads and comments
  again. If either ref moved, discard the preflight and repeat the review
  against the new pair, even if the patch looks identical. A new head also
  needs its own `just test` summary. Repeat this check before any later merge.

## Return the report

Report **BLOCKED** for missing work, missing or stale proof, failed or
skipped required checks, and unresolved findings. List each blocker. Mark
unrelated checks **not applicable** with a reason. Otherwise report **PASS**
for the evidence only. Include the PR URL, base, head, tree, patch comparison,
test summaries, behavior results, and review findings. Report Erik's approval
separately. Without it, the PR cannot merge.

## Try a read-only Pstack handoff

> Follow `docs/merge-checklist.md` for `erikfors/herdr-app` PR #124.
> Check the queued preview help and the native bounds assertion after redraw.
> Return the report here only. Don't post, approve, or merge anything.

For a negative control, compare the old and proposed test bodies:

```powershell
git grep -n -F 'native bounds in' $base -- src/window.rs
git grep -n -F 'native bounds in' $tree -- src/window.rs
```

The sample review produced two results. The IDs below are abbreviated.
Don't reuse this evidence for a later review.

- **BLOCKED** with the old test body. Base `e30e822` already ran
  `background_images_wait_for_the_requesting_chat`, but the first search
  found no native bounds assertion.
- **PASS** for the evidence on [PR #124](https://github.com/erikfors/herdr-app/pull/124).
  The reviewed patch matched the changes in tree `a6bffb9`. Both the queued
  preview help and the assertion were present. All 13 groups passed on head
  `7b71b36` and in preflight `8f76a06` against `e30e822`. The hidden test
  passed. It does not prove foreground focus. No UI behavior, launcher, or
  mobile code changed. No review findings were open. Erik had not approved.
