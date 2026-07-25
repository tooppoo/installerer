import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { validateInstallerConfig } from "../../src/installerConfig";
import { generateInstaller } from "../../src/installerGenerator";
import { startFixtureServer } from "../helpers/fixtureServer";
import type { FixtureServer } from "../helpers/fixtureServer";
import {
  buildArchive,
  buildZipWithDuplicateEntries,
  checksumRow,
  createInstallerRunEnv,
  rewriteBaseUrlForTest,
} from "../helpers/runtimeE2e";

/**
 * Archive entry uniqueness and extracted entry type, end to end (issue #39).
 *
 * Every case runs the generated script as a real `sh` process against real
 * `tar` / `unzip`, because the behavior under test is exactly what those tools
 * do with an archive the runtime did not build: entry order, entry types, and
 * how a member operand is matched.
 *
 * This suite is deliberately kept separate from
 * `generatedInstallerRuntime.e2e.test.ts` and free of GNU-only assumptions, so
 * the same file can run on both Linux and macOS CI (`e2e-macos` in ci.yml) and
 * prove both platforms enforce the identical contract. The checksum backend is
 * left to the runtime's own selection — `sha256sum` on Linux, `shasum` on macOS
 * — instead of being pinned per platform.
 */

const OWNER = "fixture-owner";
const REPO = "fixture-repo";
const CHECKSUM_FILE_NAME = "SHA256SUMS";
const BINARY_PATH = "bin/demo";
const BINARY_CONTENT = "#!/bin/sh\necho demo fixture\n";
const PINNED_VERSION = "v1.0.0";
const PIN_ARGS = ["--version", PINNED_VERSION];

type ArchiveFormat = "tar.gz" | "zip";

function config(format: ArchiveFormat) {
  return {
    owner: OWNER,
    repo: REPO,
    binary: { name: "demo", pathInArchive: BINARY_PATH },
    archive: { format, nameTemplate: `{bin}_{version}_{os}_{arch}.${format}` },
    checksum: { fileName: CHECKSUM_FILE_NAME, algorithm: "sha256" },
    targets: [{ os: "linux", arch: "x86_64" }],
    defaults: { installDir: "$HOME/.local/bin" },
  };
}

function assetNameFor(format: ArchiveFormat): string {
  return `demo_${PINNED_VERSION}_linux_x86_64.${format}`;
}

/** Both archive formats must reach the same accept/reject verdict (issue #39). */
const FORMATS: { format: ArchiveFormat }[] = [{ format: "tar.gz" }, { format: "zip" }];

let server: FixtureServer;

beforeAll(() => {
  server = startFixtureServer();
});

afterAll(() => {
  server.stop();
});

beforeEach(() => {
  server.clear();
});

function testScript(format: ArchiveFormat): string {
  const result = validateInstallerConfig(config(format));
  if (!result.ok) {
    throw new Error(`e2e fixture config must be valid: ${JSON.stringify(result.errors)}`);
  }

  return rewriteBaseUrlForTest(generateInstaller(result.config), server.baseUrl);
}

/** Publishes `archive` under the pinned tag, with a checksum row that matches it. */
function serveArchive(format: ArchiveFormat, archive: Uint8Array): void {
  const assetName = assetNameFor(format);
  server.setTaggedRelease(OWNER, REPO, PINNED_VERSION, {
    [CHECKSUM_FILE_NAME]: checksumRow(archive, assetName),
    [assetName]: archive,
  });
}

function placeExistingBinary(installDir: string): string {
  mkdirSync(installDir, { recursive: true });
  const path = join(installDir, "demo");
  writeFileSync(path, "existing binary\n");
  return path;
}

describe.each(FORMATS)("$format archive entry uniqueness", ({ format }) => {
  test("installs when exactly one entry carries the configured path", async () => {
    // Near-miss names on both sides of the configured path, plus a symlink at
    // an unrelated path: the check counts whole-name equality only, and looks
    // at the target entry alone rather than at the rest of the archive.
    serveArchive(
      format,
      buildArchive(format, [
        { path: "bin/demo-extra", content: "not the binary\n" },
        { path: BINARY_PATH, content: BINARY_CONTENT },
        { path: "bin/other", symlinkTo: "/etc/passwd" },
      ]),
    );

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(format), { args: PIN_ARGS });

    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(readFileSync(join(env.defaultInstallDir, "demo"), "utf8")).toBe(BINARY_CONTENT);
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("rejects two entries carrying the configured path before extracting either", async () => {
    // Which of the two an extraction yields depends on entry order and on the
    // extracting tool, and `unzip` does not even decide it silently — it stops
    // to ask whether to replace the first one, reading the answer from the
    // installer's own stdin. Neither outcome is a binary the install may trust.
    serveArchive(
      format,
      format === "tar.gz"
        ? buildArchive(format, [
            { path: BINARY_PATH, content: "first entry\n" },
            { path: BINARY_PATH, content: "second entry\n" },
          ])
        : buildZipWithDuplicateEntries(BINARY_PATH, ["first entry\n", "second entry\n"]),
    );

    const env = createInstallerRunEnv();
    const existing = placeExistingBinary(env.defaultInstallDir);
    const run = await env.run(testScript(format), { args: PIN_ARGS });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`archive contains 2 entries matching ${BINARY_PATH}`);
    // The ambiguity is its own error class, reported before any extraction.
    expect(run.stderr).not.toContain("failed to extract");
    expect(run.stderr).not.toContain("archive entry not found");
    expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("rejects a missing entry as missing, not as a failed extraction", async () => {
    serveArchive(format, buildArchive(format, [{ path: "README", content: "no binary here\n" }]));

    const env = createInstallerRunEnv();
    const existing = placeExistingBinary(env.defaultInstallDir);
    const run = await env.run(testScript(format), { args: PIN_ARGS });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`archive entry not found: ${BINARY_PATH}`);
    expect(run.stderr).not.toContain("failed to extract");
    expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test.each([
    { relation: "extends", entry: `${BINARY_PATH}-2` },
    { relation: "ends with", entry: `prefix-${BINARY_PATH}` },
    { relation: "nests under", entry: `${BINARY_PATH}/inner` },
  ])("does not accept an entry name that only $relation the configured path", async ({ entry }) => {
    serveArchive(format, buildArchive(format, [{ path: entry, content: BINARY_CONTENT }]));

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(format), { args: PIN_ARGS });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`archive entry not found: ${BINARY_PATH}`);
    expect(existsSync(join(env.defaultInstallDir, "demo"))).toBe(false);
    expect(run.leftoverTmpEntries).toEqual([]);
  });
});

/**
 * A configured path made of digits is a valid config, and it is the case where
 * awk's numeric-string comparison rules bite: values passed with `-v` and fields
 * that look numeric are compared numerically unless both sides are forced to
 * strings, so `100` would equal an entry named `1e2` and be told apart from one
 * named `100.0` only by value.
 */
describe.each(FORMATS)("$format numeric configured path", ({ format }) => {
  const NUMERIC_PATH = "100";

  function numericConfig() {
    return { ...config(format), binary: { name: "demo", pathInArchive: NUMERIC_PATH } };
  }

  function numericScript(): string {
    const result = validateInstallerConfig(numericConfig());
    if (!result.ok) {
      throw new Error(
        `numeric pathInArchive must be a valid config: ${JSON.stringify(result.errors)}`,
      );
    }

    return rewriteBaseUrlForTest(generateInstaller(result.config), server.baseUrl);
  }

  test("installs the entry named 100 alongside an entry named 100.0", async () => {
    serveArchive(
      format,
      buildArchive(format, [
        { path: NUMERIC_PATH, content: BINARY_CONTENT },
        { path: "100.0", content: "a different file with the same numeric value\n" },
      ]),
    );

    const env = createInstallerRunEnv();
    const run = await env.run(numericScript(), { args: PIN_ARGS });

    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(readFileSync(join(env.defaultInstallDir, "demo"), "utf8")).toBe(BINARY_CONTENT);
  });

  test("reports an entry named 1e2 as no entry named 100", async () => {
    serveArchive(format, buildArchive(format, [{ path: "1e2", content: BINARY_CONTENT }]));

    const env = createInstallerRunEnv();
    const run = await env.run(numericScript(), { args: PIN_ARGS });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`archive entry not found: ${NUMERIC_PATH}`);
    expect(run.stderr).not.toContain("failed to extract");
    expect(existsSync(join(env.defaultInstallDir, "demo"))).toBe(false);
  });
});

/**
 * `tar` is the format where one stored name can be spelled more than one way:
 * BSD `tar` skips a `.` component anywhere in a stored name and collapses
 * redundant slashes when it matches a member operand, so every spelling below is
 * a member BSD `tar` would extract for `bin/demo` and GNU `tar` would not. `zip`
 * needs no such cases for a different reason than the `zip` writer's
 * normalization: Info-ZIP `unzip` matches stored names literally, so none of
 * these spellings matches there even when an archive is crafted to hold one.
 */
describe.each([
  { spelling: "a leading ./", entry: `./${BINARY_PATH}` },
  { spelling: "an interior /./", entry: "bin/./demo" },
  { spelling: "a doubled slash", entry: "bin//demo" },
])("tar.gz entry spelled with $spelling", ({ entry }) => {
  test("rejects an archive holding both that spelling and the exact name as ambiguous", async () => {
    // Counting only exact names would call this unique and leave the installed
    // binary to whichever member BSD tar extracted last.
    serveArchive(
      "tar.gz",
      buildArchive("tar.gz", [
        { path: entry, content: "the other spelling's entry\n" },
        { path: BINARY_PATH, content: BINARY_CONTENT },
      ]),
    );

    const env = createInstallerRunEnv();
    const existing = placeExistingBinary(env.defaultInstallDir);
    const run = await env.run(testScript("tar.gz"), { args: PIN_ARGS });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`archive contains 2 entries matching ${BINARY_PATH}`);
    expect(run.stderr).not.toContain("failed to extract");
    expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("rejects an archive whose only match is that spelling", async () => {
    // GNU tar would fail to extract this and BSD tar would install it, so the
    // spelling is rejected on both rather than left to the host's tar.
    serveArchive("tar.gz", buildArchive("tar.gz", [{ path: entry, content: BINARY_CONTENT }]));

    const env = createInstallerRunEnv();
    const existing = placeExistingBinary(env.defaultInstallDir);
    const run = await env.run(testScript("tar.gz"), { args: PIN_ARGS });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`archive stores ${BINARY_PATH} under an equivalent path spelling`);
    expect(run.stderr).not.toContain("failed to extract");
    expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
    expect(run.leftoverTmpEntries).toEqual([]);
  });
});

/**
 * Config validation rejects glob metacharacters in `binary.pathInArchive`, so
 * the generator never emits one. Overwriting the emitted constant is what makes
 * the runtime's own matching observable on such a value — the case that matters
 * for `zip`, whose member operand is a pattern rather than a literal name.
 */
function scriptWithRawBinaryPath(format: ArchiveFormat, rawPath: string): string {
  const script = testScript(format);
  const replaced = script.replace(
    /^BINARY_PATH_IN_ARCHIVE=.*$/m,
    `BINARY_PATH_IN_ARCHIVE='${rawPath}'`,
  );
  // A drifted constant name would silently run the original safe path and pass
  // for the wrong reason.
  expect(replaced).not.toBe(script);
  return replaced;
}

describe.each(FORMATS)("$format configured path is matched literally", ({ format }) => {
  test.each(["bin/*", "bin/dem?", "bin/[d]emo"])(
    "treats %j as a name, not as a pattern that could match bin/demo",
    async (rawPath) => {
      serveArchive(format, buildArchive(format, [{ path: BINARY_PATH, content: BINARY_CONTENT }]));

      const env = createInstallerRunEnv();
      const run = await env.run(scriptWithRawBinaryPath(format, rawPath), { args: PIN_ARGS });

      expect(run.status).toBe(1);
      expect(run.stderr).toContain(`archive entry not found: ${rawPath}`);
      expect(existsSync(join(env.defaultInstallDir, "demo"))).toBe(false);
      expect(run.leftoverTmpEntries).toEqual([]);
    },
  );
});

/**
 * Shims `command` so it fails for `disabledFlag` and otherwise runs the real
 * one. `exec`ing the absolute path is what keeps the rest of the install
 * working, so a failure below can only come from the disabled invocation and
 * not from a shim that broke everything it touched.
 */
function delegatingShim(command: string, disabledFlag?: string): string {
  const real = Bun.which(command);
  if (real === null) {
    throw new Error(`${command} must be installed to run this suite`);
  }

  const guard =
    disabledFlag === undefined
      ? ""
      : `for arg in "$@"; do
  case "$arg" in
    ${disabledFlag}) printf '%s\\n' "${command} shim: ${disabledFlag} disabled" >&2; exit 1 ;;
  esac
done
`;
  return `#!/bin/sh\n${guard}exec ${real} "$@"\n`;
}

describe.each([
  { format: "tar.gz" as const, command: "tar", listFlag: "-tzf" },
  { format: "zip" as const, command: "unzip", listFlag: "-Z1" },
])("$format listing failure", ({ format, command, listFlag }) => {
  test("stops the install instead of extracting an unlisted archive", async () => {
    serveArchive(format, buildArchive(format, [{ path: BINARY_PATH, content: BINARY_CONTENT }]));

    const env = createInstallerRunEnv({
      commandShims: { [command]: delegatingShim(command, listFlag) },
    });
    const existing = placeExistingBinary(env.defaultInstallDir);
    const run = await env.run(testScript(format), { args: PIN_ARGS });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`failed to list ${format} archive entries`);
    expect(run.stderr).not.toContain("failed to extract");
    expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("the same shim installs when the listing is left working", async () => {
    // Control for the case above: without it, a shim that broke every
    // invocation of the command would produce the same failure.
    serveArchive(format, buildArchive(format, [{ path: BINARY_PATH, content: BINARY_CONTENT }]));

    const env = createInstallerRunEnv({
      commandShims: { [command]: delegatingShim(command) },
    });
    const run = await env.run(testScript(format), { args: PIN_ARGS });

    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(readFileSync(join(env.defaultInstallDir, "demo"), "utf8")).toBe(BINARY_CONTENT);
  });
});

describe.each(FORMATS)("$format extracted entry type", ({ format }) => {
  test("rejects a symlink entry as a symlink, whatever it points at", async () => {
    serveArchive(format, buildArchive(format, [{ path: BINARY_PATH, symlinkTo: "/etc/passwd" }]));

    const env = createInstallerRunEnv();
    const existing = placeExistingBinary(env.defaultInstallDir);
    const run = await env.run(testScript(format), { args: PIN_ARGS });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`archive binary entry must not be a symlink: ${BINARY_PATH}`);
    // The link target is a regular file, so a lone `-f` test would have
    // accepted it and installed /etc/passwd's content.
    expect(run.stderr).not.toContain("is not a regular file");
    expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
    expect(run.leftoverTmpEntries).toEqual([]);
  });
});

describe("tar.gz extracted entry type", () => {
  test("rejects a FIFO entry as a non-regular file", async () => {
    // A FIFO stands in for every non-regular type the `-f` test rejects alike:
    // a device node cannot be created without privileges, and neither `tar` nor
    // `zip` stores a socket at all. `zip` cannot store a FIFO either, which is
    // why this case is tar.gz-only.
    serveArchive("tar.gz", buildArchive("tar.gz", [{ path: BINARY_PATH, fifo: true }]));

    const env = createInstallerRunEnv();
    const existing = placeExistingBinary(env.defaultInstallDir);
    const run = await env.run(testScript("tar.gz"), { args: PIN_ARGS });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`archive binary entry is not a regular file: ${BINARY_PATH}`);
    expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("installs a hardlinked entry that extracts as a regular file", async () => {
    // Sharing an inode with another archive member is not itself a reason to
    // reject: `tar` stores the first of the pair as an ordinary file, so the
    // extracted result is a regular file and the install may proceed.
    serveArchive(
      "tar.gz",
      buildArchive("tar.gz", [
        { path: BINARY_PATH, content: BINARY_CONTENT },
        { path: "bin/demo-alias", hardlinkTo: BINARY_PATH },
      ]),
    );

    const env = createInstallerRunEnv();
    const run = await env.run(testScript("tar.gz"), { args: PIN_ARGS });

    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(readFileSync(join(env.defaultInstallDir, "demo"), "utf8")).toBe(BINARY_CONTENT);
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("reports a hardlink entry whose target is not extracted as a failed extraction", async () => {
    // The mirror image of the case above: `tar` stores the second member as a
    // link to the first, and extracting only that member leaves the link
    // unresolvable. It fails as an extraction failure rather than installing
    // anything, which is the outcome the entry-type policy requires.
    serveArchive(
      "tar.gz",
      buildArchive("tar.gz", [
        { path: "bin/demo-source", content: BINARY_CONTENT },
        { path: BINARY_PATH, hardlinkTo: "bin/demo-source" },
      ]),
    );

    const env = createInstallerRunEnv();
    const existing = placeExistingBinary(env.defaultInstallDir);
    const run = await env.run(testScript("tar.gz"), { args: PIN_ARGS });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`failed to extract ${BINARY_PATH} from tar.gz archive`);
    expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
    expect(run.leftoverTmpEntries).toEqual([]);
  });
});
