/**
 * Generates the repository's own committed `install.sh` from `installerer.kdl`,
 * and in `--check` mode fails when the committed file is stale.
 *
 * This artifact is not an ordinary build output. `README.md` tells users to
 * `curl` it from the `main` branch and pipe it to `sh`, and
 * `.github/release-artifacts.json` names it as the script the installer smoke
 * test executes on every supported target — so the committed bytes are what
 * people run. The smoke test catches a *broken* file; only this check catches a
 * *stale* one, which a generator change produces silently (issue #39 shipped
 * two such commits before a reviewer noticed).
 *
 * Both modes drive `generateCommand`, the implementation behind
 * `installerer generate`, rather than calling `parseKdlText` ->
 * `validateInstallerConfigKdl` -> `generateInstaller` here. Re-spelling that
 * pipeline is the one shape that can report "in sync" while the documented
 * command would write different bytes: the two agree today only because
 * `generate` happens to write the generator's return value verbatim.
 *
 * The check compares raw bytes, deliberately unlike the snapshot helper in
 * `packages/core/test/helpers/snapshot.ts`, which normalizes: a snapshot is a
 * regression contract, while this file's exact bytes are executed by users.
 *
 * It relies on `generateInstaller` being byte-identical whatever
 * `generatorVersion` it receives (asserted by
 * `packages/core/src/generatedInstaller/renderContext.test.ts`, decided in
 * `docs/adr/20260703T144753Z_generator-version-injection-boundary.md`), which
 * is what keeps `just release-prepare`'s version bump from staling the
 * artifact. If a renderer ever does emit the version, the fix is to regenerate
 * and commit `install.sh` as part of the release flow — never to normalize the
 * version out of the comparison, which would leave a hole real drift can hide
 * in.
 *
 * Usage:
 *   bun scripts/generate-root-installer.ts          # (re)generate install.sh
 *   bun scripts/generate-root-installer.ts --check  # fail if install.sh is stale
 */
import { Buffer } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { generateCommand } from "../packages/cli/src/commands/generate";

const root = path.dirname(import.meta.dir);
const configArg = "installerer.kdl";
const outputPath = path.join(root, "install.sh");
const relativeOutputPath = path.relative(root, outputPath);

/**
 * Runs the real `generate` command for this repository's own config, writing to
 * `outPath`, and returns the command's exit code. Both modes go through this one
 * argv, because a second, separately spelled invocation reintroduces exactly the
 * drift this script exists to detect.
 *
 * The exit code is returned rather than acted on here so a caller holding a
 * temporary directory can clean it up first: `process.exit` skips pending
 * `finally` blocks.
 */
function generateTo(outPath: string): number {
  const result = generateCommand.run(["--config", configArg, "--out", outPath], root);

  // The command's stderr is the only channel that says why generation failed —
  // the follow-up line below reports the exit code alone — so it is passed
  // through verbatim whatever the outcome. On success it instead carries
  // archive-template warnings, which describe the config rather than drift and
  // so do not fail the run.
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }

  if (result.exitCode !== 0) {
    process.stderr.write(
      `installerer generate from ${configArg} failed: exit ${result.exitCode}\n`,
    );
  }

  return result.exitCode;
}

/**
 * A failed generation is kept distinct from a verdict about the committed file.
 * An unreadable or invalid config makes the command write nothing, so comparing
 * against a file that was never written would report drift, or the absence of
 * it, for a reason that has nothing to do with the artifact.
 */
type CheckOutcome =
  | { kind: "in-sync" }
  | { kind: "stale"; lineEndingsOnly: boolean }
  | { kind: "generate-failed"; exitCode: number };

if (process.argv.includes("--check")) {
  const workDir = await mkdtemp(path.join(tmpdir(), "installerer-root-installer-"));
  let outcome: CheckOutcome;

  try {
    // Generated into a temporary directory, not next to the committed file:
    // `generate` has no dry-run mode, and its atomic write places a
    // `.installerer-generate-*.tmp` sibling of the output path.
    const candidatePath = path.join(workDir, "install.sh");
    const exitCode = generateTo(candidatePath);

    if (exitCode !== 0) {
      outcome = { kind: "generate-failed", exitCode };
    } else {
      // Compared as bytes, not as decoded text, because decoding hides exactly
      // the corruption that matters here: `Bun.file().text()` strips a leading
      // BOM, so a committed install.sh carrying one — an ordinary artifact of
      // editing it on Windows — would read as in sync while shipping EF BB BF
      // ahead of the shebang. Two different invalid UTF-8 sequences likewise
      // both decode to U+FFFD.
      const expected = Buffer.from(await Bun.file(candidatePath).arrayBuffer());
      const existing = (await Bun.file(outputPath).exists())
        ? Buffer.from(await Bun.file(outputPath).arrayBuffer())
        : null;

      outcome =
        existing !== null && existing.equals(expected)
          ? { kind: "in-sync" }
          : {
              kind: "stale",
              lineEndingsOnly:
                existing !== null &&
                existing.toString("utf8").replace(/\r\n/g, "\n") === expected.toString("utf8"),
            };
    }
  } finally {
    // Every exit below happens after this cleanup, because `process.exit` would
    // skip it.
    await rm(workDir, { recursive: true, force: true });
  }

  if (outcome.kind === "generate-failed") {
    process.exit(outcome.exitCode);
  }

  if (outcome.kind === "in-sync") {
    console.log(`${relativeOutputPath} is in sync.`);
  } else {
    console.error(`${relativeOutputPath} is out of sync with ${configArg}.`);
    if (outcome.lineEndingsOnly) {
      // Reported, not accepted: the committed bytes are still wrong.
      // `.gitattributes` pins `*.sh` to LF, so reaching here means the working
      // tree was written some other way.
      console.error(`${relativeOutputPath} differs only in line endings; check it out with LF.`);
    }
    console.error("Run: bun run installer:generate");
    process.exit(1);
  }
} else {
  const exitCode = generateTo(outputPath);
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
  console.log(`Generated ${relativeOutputPath}.`);
}
