import { test } from "bun:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("fixture homes fit beside a standalone worktree but not one in an ignored folder", () => {
  const root = mkdtempSync(join(tmpdir(), "herdr-fixtures-"));
  const repo = join(root, "main");
  const standalone = join(root, "standalone");
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  const check = cwd => spawnSync(process.execPath, [join(import.meta.dir, "check-fixture-parent.js")],
    { cwd, encoding: "utf8" });
  try {
    execFileSync("git", ["init", "-q", repo]);
    writeFileSync(join(repo, ".gitignore"), "/target/\n");
    git("add", ".gitignore");
    git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
    git("worktree", "add", "--detach", standalone);
    const normal = check(standalone);
    assert.equal(normal.status, 0, normal.stderr);

    for (const outer of [repo, standalone]) {
      const nested = join(outer, "target", "nested");
      git("worktree", "add", "--detach", nested);
      const result = check(nested);
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes(join(outer, ".git")), result.stderr);
      assert.match(result.stderr, /standalone checkout/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
