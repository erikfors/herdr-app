import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const parent = dirname(realpathSync.native(process.cwd()));
for (let dir = parent; ; dir = dirname(dir)) {
  const marker = join(dir, ".git");
  if (lstatSync(marker, { throwIfNoEntry: false })) {
    console.error(`ci: Test homes beside this checkout would be inside Git. Found ${marker} above or in ${parent}.`);
    console.error("Use a standalone checkout or put the worktree outside every repository, even ignored folders.");
    process.exit(1);
  }
  if (dirname(dir) === dir) break;
}
