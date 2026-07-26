/**
 * Runs ShellCheck over the generated installer for every valid fixture
 * (issue #57). Snapshot tests, static assertions, and runtime e2e tests
 * already cover behavior; this adds basic POSIX sh quality checks on top,
 * without replacing them.
 *
 * The repository's own committed `install.sh` is checked as well, because it is
 * the file `README.md` tells users to pipe into `sh` — it has to clear the same
 * POSIX sh bar as freshly generated output. It is checked exactly as committed;
 * whether it is still current is `bun run installer:check`'s job, so do not add
 * a regeneration step here.
 *
 * Usage:
 *   bun run shellcheck:generated
 *   bun scripts/ci/shellcheck-generated.ts
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { generateInstaller } from "../../packages/core/src/installerGenerator";
import { parseInstallerConfig } from "../../packages/core/src/installerConfig";
import { loadValidFixtures } from "../../packages/core/test/helpers/fixtures";

async function runShellcheck(args: readonly string[]): Promise<number> {
  const proc = Bun.spawn(["shellcheck", ...args], {
    stdout: "inherit",
    stderr: "inherit",
  });
  return proc.exited;
}

const repoRoot = path.join(import.meta.dir, "..", "..");
const committedInstallerPath = path.join(repoRoot, "install.sh");

async function main(): Promise<void> {
  console.log("ShellCheck version:");
  const versionExitCode = await runShellcheck(["--version"]);
  if (versionExitCode !== 0) {
    process.exit(versionExitCode);
  }

  // Checked before the work directory exists, and fatal rather than skipped: a
  // missing artifact must not quietly reduce this run to the fixtures.
  if (!(await Bun.file(committedInstallerPath).exists())) {
    throw new Error(
      `${path.relative(repoRoot, committedInstallerPath)} is missing. It is a committed generated ` +
        "artifact that README tells users to pipe into sh and the installer smoke test runs. " +
        "Run: bun run installer:generate",
    );
  }

  const fixtures = loadValidFixtures();
  const workDir = await mkdtemp(path.join(tmpdir(), "installerer-shellcheck-"));

  try {
    const scriptPaths: string[] = [];
    for (const fixture of fixtures) {
      const parsed = parseInstallerConfig(fixture.json);
      if (!parsed.ok) {
        throw new Error(
          `fixture ${fixture.name} failed to parse: ${JSON.stringify(parsed.errors)}`,
        );
      }

      const script = generateInstaller(parsed.config);
      const scriptPath = path.join(workDir, `${fixture.name}.sh`);
      await writeFile(scriptPath, script);
      scriptPaths.push(scriptPath);
    }

    // The committed installer is passed by its real path rather than copied
    // into workDir, so ShellCheck reports findings against `install.sh` instead
    // of a temporary name nobody can open.
    console.log(
      `Running ShellCheck over ${scriptPaths.length} generated installer(s) and the committed ${path.relative(
        repoRoot,
        committedInstallerPath,
      )}...`,
    );
    const exitCode = await runShellcheck([
      "-s",
      "sh",
      "--severity=warning",
      ...scriptPaths,
      committedInstallerPath,
    ]);

    if (exitCode !== 0) {
      process.exitCode = exitCode;
      return;
    }
    console.log("shellcheck:generated: ok");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

await main();
