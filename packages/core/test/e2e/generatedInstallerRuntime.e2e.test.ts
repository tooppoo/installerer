import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { validateInstallerConfig } from "../../src/installerConfig";
import { generateInstaller } from "../../src/installerGenerator";
import { RELEASE_ASSET_PATH_SHAPE, startFixtureServer } from "../helpers/fixtureServer";
import type { FixtureServer } from "../helpers/fixtureServer";
import {
  buildArchive,
  checksumRow,
  createInstallerRunEnv,
  rewriteBaseUrlForTest,
  sha256Hex,
} from "../helpers/runtimeE2e";
import { assertGeneratedInstallerContract } from "../helpers/staticAssertions";

/**
 * Fixture-based runtime e2e for the generated installer (issue #13).
 *
 * The generated script runs as a real `sh` process with real curl / tar /
 * unzip / sha256sum, downloading from a local fixture HTTP server that
 * accepts the GitHub Release download path shape. No real GitHub Release is
 * involved. OS/arch detection is simulated with a `uname` PATH shim so the
 * suite does not depend on the CI host.
 *
 * Fixture configs deliberately use a configured checksum file name
 * (`SHA256SUMS`) instead of the representative `checksums.txt` so a runtime
 * that hard-codes the representative name fails here.
 */

const OWNER = "fixture-owner";
const REPO = "fixture-repo";
const CHECKSUM_FILE_NAME = "SHA256SUMS";

const WITH_VERSION_CONFIG = {
  owner: OWNER,
  repo: REPO,
  binary: { name: "demo", pathInArchive: "bin/demo" },
  archive: { format: "tar.gz", nameTemplate: "{bin}_{version}_{os}_{arch}.tar.gz" },
  checksum: { fileName: CHECKSUM_FILE_NAME, algorithm: "sha256" },
  targets: [{ os: "linux", arch: "x86_64" }],
  defaults: { installDir: "$HOME/.local/bin" },
};

const WITHOUT_VERSION_CONFIG = {
  owner: OWNER,
  repo: REPO,
  binary: { name: "demo", pathInArchive: "demo" },
  archive: { format: "zip", nameTemplate: "{bin}_{os}_{arch}.zip" },
  checksum: { fileName: CHECKSUM_FILE_NAME, algorithm: "sha256" },
  targets: [{ os: "linux", arch: "x86_64" }],
  defaults: { installDir: "$HOME/.local/bin" },
};

/** Custom (non-preset) architecture labels (issue #76), distinct per canonical arch. */
const CUSTOM_ARCH_LABEL_CONFIG = {
  ...WITHOUT_VERSION_CONFIG,
  architectureLabels: { x86_64: "x64", aarch64: "arm64-v8a" },
};

/** Per-OS architecture labels: the same canonical arch publishes under a different label per OS. */
const PER_OS_ARCH_LABEL_CONFIG = {
  ...WITHOUT_VERSION_CONFIG,
  targets: [
    { os: "linux", arch: "x86_64" },
    { os: "darwin", arch: "x86_64" },
  ],
  architectureLabels: {
    linux: { x86_64: "x86_64" },
    darwin: { x86_64: "amd64" },
  },
};

const LATEST_BINARY = "#!/bin/sh\necho demo latest fixture\n";
const PINNED_BINARY = "#!/bin/sh\necho demo pinned fixture\n";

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

function generateProductionScript(config: unknown): string {
  const result = validateInstallerConfig(config);
  if (!result.ok) {
    throw new Error(`e2e fixture config must be valid: ${JSON.stringify(result.errors)}`);
  }

  const script = generateInstaller(result.config);

  // The production output must not carry any test URL, base URL override, or
  // non-GitHub network path before the harness applies the test-only seam.
  assertGeneratedInstallerContract(script, {
    archiveFormat: result.config.archive.format,
    hasVersionPlaceholder: result.config.archive.nameTemplate.includes("{version}"),
  });
  expect(script).not.toContain("http://");

  return script;
}

function testScript(config: unknown): string {
  return rewriteBaseUrlForTest(generateProductionScript(config), server.baseUrl);
}

function expectRequests(expected: string[]): void {
  expect(server.requestLog).toEqual(expected);
  for (const path of server.requestLog) {
    expect(path).toMatch(RELEASE_ASSET_PATH_SHAPE);
  }
}

/** stderr of one `fail` call: the prefixed headline plus one space-indented line per diagnostic detail. */
function failure(headline: string, ...details: string[]): string {
  return [`installerer: ${headline}`, ...details.map((detail) => ` ${detail}`), ""].join("\n");
}

/**
 * stderr of one `curl_download` progress line. Composing an expected stderr out
 * of these is what lets a whole install flow be pinned exactly, so a print that
 * reappears on either stream has to be declared rather than absorbed by a
 * substring assertion (issue #49).
 */
function requesting(path: string): string {
  return `installerer: requesting ${server.baseUrl}${path}\n`;
}

function expectInstalledBinary(installDir: string, name: string, content: string): void {
  const installedPath = join(installDir, name);
  expect(existsSync(installedPath)).toBe(true);
  expect(readFileSync(installedPath, "utf8")).toBe(content);
  // Exact match, not just "some execute bit": install_binary() sets the mode via `chmod -- 755`, an absolute mode rather than `+x`, so it must always land on 0755 regardless of the invoking shell's umask (issue #38).
  expect(statSync(installedPath).mode & 0o777).toBe(0o755);
}

function placeExistingBinary(installDir: string, name: string, content: string): string {
  mkdirSync(installDir, { recursive: true });
  const path = join(installDir, name);
  writeFileSync(path, content);
  return path;
}

describe("with-version runtime e2e (tar.gz)", () => {
  const archive = buildArchive("tar.gz", [{ path: "bin/demo", content: LATEST_BINARY }]);
  const pinnedArchive = buildArchive("tar.gz", [{ path: "bin/demo", content: PINNED_BINARY }]);
  const latestAssetName = "demo_v2.0.0_linux_x86_64.tar.gz";
  const pinnedAssetName = "demo_v1.0.0_linux_x86_64.tar.gz";
  /** Index-scan row content only needs a matching filename; the hash is never checked here. */
  const indexRow = (filename: string) => `${"0".repeat(64)}  ${filename}\n`;

  test("latest install resolves the tag from a checksum-index scan, then installs from that tag", async () => {
    server.setLatestRelease(OWNER, REPO, { [CHECKSUM_FILE_NAME]: indexRow(latestAssetName) });
    server.setTaggedRelease(OWNER, REPO, "v2.0.0", {
      [CHECKSUM_FILE_NAME]: checksumRow(archive, latestAssetName),
      [latestAssetName]: archive,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG));

    expect(run.stdout).toBe("");
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("installerer: resolved latest version v2.0.0");
    expect(run.stderr).toContain(`installed demo to ${env.defaultInstallDir}/demo`);

    // --install-dir omitted: the default must resolve to $HOME/.local/bin.
    expectInstalledBinary(env.defaultInstallDir, "demo", LATEST_BINARY);

    // Exactly checksum index -> tag-specific checksum -> tag-specific archive,
    // all in the GitHub Release download path shape; nothing else (no API,
    // no raw/gist).
    expectRequests([
      `/${OWNER}/${REPO}/releases/latest/download/${CHECKSUM_FILE_NAME}`,
      `/${OWNER}/${REPO}/releases/download/v2.0.0/${CHECKSUM_FILE_NAME}`,
      `/${OWNER}/${REPO}/releases/download/v2.0.0/${latestAssetName}`,
    ]);

    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("pinned install never touches the checksum index", async () => {
    server.setTaggedRelease(OWNER, REPO, "v1.0.0", {
      [CHECKSUM_FILE_NAME]: checksumRow(pinnedArchive, pinnedAssetName),
      [pinnedAssetName]: pinnedArchive,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG), {
      args: ["--version", "v1.0.0"],
    });

    expect(run.stdout).toBe("");
    expect(run.status).toBe(0);
    expect(run.stderr).not.toContain("resolved latest version");
    expectInstalledBinary(env.defaultInstallDir, "demo", PINNED_BINARY);
    expectRequests([
      `/${OWNER}/${REPO}/releases/download/v1.0.0/${CHECKSUM_FILE_NAME}`,
      `/${OWNER}/${REPO}/releases/download/v1.0.0/${pinnedAssetName}`,
    ]);
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("no candidate in the checksum index fails before any tag-specific request", async () => {
    server.setLatestRelease(OWNER, REPO, {
      [CHECKSUM_FILE_NAME]: indexRow("demo_v2.0.0_darwin_aarch64.tar.gz"),
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG));

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("no release asset");
    expectRequests([`/${OWNER}/${REPO}/releases/latest/download/${CHECKSUM_FILE_NAME}`]);
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("two candidates in the checksum index are reported as ambiguous", async () => {
    server.setLatestRelease(OWNER, REPO, {
      [CHECKSUM_FILE_NAME]:
        indexRow("demo_v2.0.0_linux_x86_64.tar.gz") + indexRow("demo_v2.0.1_linux_x86_64.tar.gz"),
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG));

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("ambiguous");
    expectRequests([`/${OWNER}/${REPO}/releases/latest/download/${CHECKSUM_FILE_NAME}`]);
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("an extracted tag that is not a valid Git tag fails before any tag-specific request", async () => {
    server.setLatestRelease(OWNER, REPO, {
      [CHECKSUM_FILE_NAME]: indexRow("demo_..bad_linux_x86_64.tar.gz"),
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG));

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("not a valid Git tag");
    expectRequests([`/${OWNER}/${REPO}/releases/latest/download/${CHECKSUM_FILE_NAME}`]);
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("an extracted tag containing a slash is rejected as filename-unsafe, even though it is a valid Git tag", async () => {
    server.setLatestRelease(OWNER, REPO, {
      [CHECKSUM_FILE_NAME]: indexRow("demo_release/v2.0.0_linux_x86_64.tar.gz"),
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG));

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("not safe as a filename");
    expectRequests([`/${OWNER}/${REPO}/releases/latest/download/${CHECKSUM_FILE_NAME}`]);
    expect(run.leftoverTmpEntries).toEqual([]);
  });
});

describe("without-version runtime e2e (zip)", () => {
  const archive = buildArchive("zip", [{ path: "demo", content: LATEST_BINARY }]);
  const pinnedArchive = buildArchive("zip", [{ path: "demo", content: PINNED_BINARY }]);
  const assetName = "demo_linux_x86_64.zip";

  test("latest install downloads versionless assets directly, with no tag resolution", async () => {
    server.setLatestRelease(OWNER, REPO, {
      [CHECKSUM_FILE_NAME]: checksumRow(archive, assetName),
      [assetName]: archive,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG));

    expect(run.stdout).toBe("");
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("installerer: install source latest");
    expectInstalledBinary(env.defaultInstallDir, "demo", LATEST_BINARY);
    expectRequests([
      `/${OWNER}/${REPO}/releases/latest/download/${CHECKSUM_FILE_NAME}`,
      `/${OWNER}/${REPO}/releases/latest/download/${assetName}`,
    ]);
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("pinned install uses the tag URL and never the latest-release path", async () => {
    server.setTaggedRelease(OWNER, REPO, "v3.1.4", {
      [CHECKSUM_FILE_NAME]: checksumRow(pinnedArchive, assetName),
      [assetName]: pinnedArchive,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), {
      args: ["--version", "v3.1.4"],
    });

    expect(run.stdout).toBe("");
    expect(run.status).toBe(0);
    expectInstalledBinary(env.defaultInstallDir, "demo", PINNED_BINARY);
    expectRequests([
      `/${OWNER}/${REPO}/releases/download/v3.1.4/${CHECKSUM_FILE_NAME}`,
      `/${OWNER}/${REPO}/releases/download/v3.1.4/${assetName}`,
    ]);
    expect(run.leftoverTmpEntries).toEqual([]);
  });
});

describe("custom architecture label mapping e2e", () => {
  test("a custom (non-preset) asset_arch_label is used to build the download URL", async () => {
    const archive = buildArchive("zip", [{ path: "demo", content: LATEST_BINARY }]);
    const assetName = "demo_linux_x64.zip";
    server.setLatestRelease(OWNER, REPO, {
      [CHECKSUM_FILE_NAME]: checksumRow(archive, assetName),
      [assetName]: archive,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(CUSTOM_ARCH_LABEL_CONFIG));

    expect(run.stdout).toBe("");
    expect(run.status).toBe(0);
    expectInstalledBinary(env.defaultInstallDir, "demo", LATEST_BINARY);
    expectRequests([
      `/${OWNER}/${REPO}/releases/latest/download/${CHECKSUM_FILE_NAME}`,
      `/${OWNER}/${REPO}/releases/latest/download/${assetName}`,
    ]);
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test.each([
    { unameOs: "Linux", assetName: "demo_linux_x86_64.zip" },
    { unameOs: "Darwin", assetName: "demo_darwin_amd64.zip" },
  ])(
    "per-OS architectureLabels resolve the label for the detected OS ($unameOs)",
    async ({ unameOs, assetName }) => {
      const archive = buildArchive("zip", [{ path: "demo", content: LATEST_BINARY }]);
      server.setLatestRelease(OWNER, REPO, {
        [CHECKSUM_FILE_NAME]: checksumRow(archive, assetName),
        [assetName]: archive,
      });

      const env = createInstallerRunEnv();
      const run = await env.run(testScript(PER_OS_ARCH_LABEL_CONFIG), { unameOs });

      expect(run.stdout).toBe("");
      expect(run.status).toBe(0);
      expectInstalledBinary(env.defaultInstallDir, "demo", LATEST_BINARY);
      expectRequests([
        `/${OWNER}/${REPO}/releases/latest/download/${CHECKSUM_FILE_NAME}`,
        `/${OWNER}/${REPO}/releases/latest/download/${assetName}`,
      ]);
      expect(run.leftoverTmpEntries).toEqual([]);
    },
  );
});

describe("dispatch and argument handling", () => {
  test("--version latest is rejected before any network access", async () => {
    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), {
      args: ["--version", "latest"],
    });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("--version latest is ambiguous");
    expectRequests([]);
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("a pinned tag containing a slash round-trips through %2F URL encoding", async () => {
    // The runtime percent-encodes the tag as a single URL path segment
    // (%2F for /), so the fixture server must decode that segment back to
    // "release/v1.2.3" — not split on the decoded slash — to find it.
    const archive = buildArchive("zip", [{ path: "demo", content: PINNED_BINARY }]);
    const assetName = "demo_linux_x86_64.zip";
    server.setTaggedRelease(OWNER, REPO, "release/v1.2.3", {
      [CHECKSUM_FILE_NAME]: checksumRow(archive, assetName),
      [assetName]: archive,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), {
      args: ["--version", "release/v1.2.3"],
    });

    expect(run.stdout).toBe("");
    expect(run.status).toBe(0);
    expectInstalledBinary(env.defaultInstallDir, "demo", PINNED_BINARY);
    expectRequests([
      `/${OWNER}/${REPO}/releases/download/release%2Fv1.2.3/${CHECKSUM_FILE_NAME}`,
      `/${OWNER}/${REPO}/releases/download/release%2Fv1.2.3/${assetName}`,
    ]);
  });
});

describe("failure handling", () => {
  const validArchive = buildArchive("tar.gz", [{ path: "bin/demo", content: PINNED_BINARY }]);
  const assetName = "demo_v1.0.0_linux_x86_64.tar.gz";
  const pinArgs = ["--version", "v1.0.0"];

  test("checksum mismatch stops before extraction and preserves the existing binary", async () => {
    // The served archive is not a valid tar.gz: if the runtime ever attempted
    // extraction, the error would be "failed to extract", not the mismatch.
    server.setTaggedRelease(OWNER, REPO, "v1.0.0", {
      [CHECKSUM_FILE_NAME]: `${"0".repeat(64)}  ${assetName}\n`,
      [assetName]: "this is not a tar.gz archive",
    });

    const env = createInstallerRunEnv();
    const existing = placeExistingBinary(env.defaultInstallDir, "demo", "existing binary\n");
    const run = await env.run(testScript(WITH_VERSION_CONFIG), { args: pinArgs });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    // Exact stderr, not a substring: this is a single-argument `fail` call, so it
    // pins that a failure with no diagnostic details still prints the headline
    // alone, with no stray indented line below it. The download progress lines
    // are spelled out for the same reason — nothing else may reach stderr on the
    // way to this failure.
    expect(run.stderr).toBe(
      requesting(`/${OWNER}/${REPO}/releases/download/v1.0.0/${CHECKSUM_FILE_NAME}`) +
        requesting(`/${OWNER}/${REPO}/releases/download/v1.0.0/${assetName}`) +
        failure("archive checksum mismatch"),
    );
    expect(run.stderr).not.toContain("failed to extract");
    expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("missing checksum row stops before extraction and preserves the existing binary", async () => {
    server.setTaggedRelease(OWNER, REPO, "v1.0.0", {
      [CHECKSUM_FILE_NAME]: checksumRow(validArchive, "some_other_asset.tar.gz"),
      [assetName]: validArchive,
    });

    const env = createInstallerRunEnv();
    const existing = placeExistingBinary(env.defaultInstallDir, "demo", "existing binary\n");
    const run = await env.run(testScript(WITH_VERSION_CONFIG), { args: pinArgs });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain(`checksum entry not found for ${assetName}`);
    expect(run.stderr).not.toContain("failed to extract");
    // A row that is absent is its own diagnosis, never reported as a malformed
    // value or as a mismatch (issue #43).
    expect(run.stderr).not.toContain("malformed checksum");
    expect(run.stderr).not.toContain("archive checksum mismatch");
    // Resolution moved ahead of the archive download, so an unusable checksum
    // file costs no transfer. The archive is served here, so its absence from
    // the request log is a runtime decision, not a missing fixture (issue #43).
    expectRequests([`/${OWNER}/${REPO}/releases/download/v1.0.0/${CHECKSUM_FILE_NAME}`]);
    expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
    expect(run.leftoverTmpEntries).toEqual([]);
  });

  test("archive without the configured binary fails and places nothing", async () => {
    const archiveWithoutBinary = buildArchive("tar.gz", [
      { path: "README", content: "no binary here\n" },
    ]);
    server.setTaggedRelease(OWNER, REPO, "v1.0.0", {
      [CHECKSUM_FILE_NAME]: checksumRow(archiveWithoutBinary, assetName),
      [assetName]: archiveWithoutBinary,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG), { args: pinArgs });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    // The archive listing is what decides this, so the entry is reported as
    // absent rather than as an extraction that failed (issue #39). Entry
    // uniqueness and type are covered in archiveEntryValidation.e2e.test.ts.
    expect(run.stderr).toContain("archive entry not found: bin/demo");
    expect(existsSync(join(env.defaultInstallDir, "demo"))).toBe(false);
    expect(run.leftoverTmpEntries).toEqual([]);
  });
});

/**
 * The generated runtime picks `sha256sum` when it exists and falls back to
 * `shasum`. Rewriting the value the first branch assigns runs the fallback
 * backend on a host that has both — a PATH shim could not, since it cannot hide
 * an existing command from `command -v`.
 */
function scriptWithShasumBackend(config: unknown): string {
  // Without a real shasum the runs below would fail as "archive checksum
  // mismatch", which reads as a product bug rather than a missing test tool.
  expect(Bun.which("shasum")).not.toBeNull();

  const script = testScript(config);
  const selection = "CHECKSUM_COMMAND='sha256sum'";
  // A drifted or duplicated assignment would leave the sha256sum backend
  // running and pass every assertion below for the wrong reason.
  expect(script.split(selection).length - 1).toBe(1);
  return script.replace(selection, "CHECKSUM_COMMAND='shasum'");
}

/** Both checksum backends must reach identical accept/reject results (issue #43). */
const CHECKSUM_BACKENDS = [
  { backend: "sha256sum", build: testScript },
  { backend: "shasum", build: scriptWithShasumBackend },
];

describe.each(CHECKSUM_BACKENDS)(
  "expected checksum format validation under the $backend backend (issue #43)",
  ({ build }) => {
    const archive = buildArchive("tar.gz", [{ path: "bin/demo", content: PINNED_BINARY }]);
    const assetName = "demo_v1.0.0_linux_x86_64.tar.gz";
    const pinArgs = ["--version", "v1.0.0"];
    const digest = sha256Hex(archive);
    const checksumRequest = `/${OWNER}/${REPO}/releases/download/v1.0.0/${CHECKSUM_FILE_NAME}`;
    const archiveRequest = `/${OWNER}/${REPO}/releases/download/v1.0.0/${assetName}`;

    /** Publishes the real archive under a checksum row carrying the given token. */
    function serveChecksumToken(token: string): void {
      server.setTaggedRelease(OWNER, REPO, "v1.0.0", {
        [CHECKSUM_FILE_NAME]: `${token}  ${assetName}\n`,
        [assetName]: archive,
      });
    }

    test.each([
      { casing: "uppercase", token: digest.toUpperCase() },
      {
        casing: "mixed-case",
        token: [...digest]
          .map((char, index) => (index % 2 === 0 ? char.toUpperCase() : char))
          .join(""),
      },
    ])("accepts a $casing 64-hex checksum and installs", async ({ token }) => {
      // An all-digit digest would make this token equal to the lowercase one
      // and silently re-test the already covered path.
      expect(token).not.toBe(digest);
      serveChecksumToken(token);

      const env = createInstallerRunEnv();
      const run = await env.run(build(WITH_VERSION_CONFIG), { args: pinArgs });

      expect(run.stdout).toBe("");
      expect(run.status).toBe(0);
      expectInstalledBinary(env.defaultInstallDir, "demo", PINNED_BINARY);
      expectRequests([checksumRequest, archiveRequest]);
      expect(run.leftoverTmpEntries).toEqual([]);
    });

    test.each([
      { shape: "63 characters", token: digest.slice(0, 63) },
      { shape: "65 characters", token: `${digest}0` },
      { shape: "a non-hex character", token: `${digest.slice(0, 63)}g` },
    ])("rejects a checksum of $shape without downloading the archive", async ({ token }) => {
      serveChecksumToken(token);

      const env = createInstallerRunEnv();
      const existing = placeExistingBinary(env.defaultInstallDir, "demo", "existing binary\n");
      const run = await env.run(build(WITH_VERSION_CONFIG), { args: pinArgs });

      expect(run.status).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain(
        `malformed checksum for ${assetName}: expected 64 hexadecimal characters`,
      );
      // Kept distinct from the neighbouring checksum error classes.
      expect(run.stderr).not.toContain("archive checksum mismatch");
      expect(run.stderr).not.toContain("checksum entry not found");
      // The rejected Release value is never echoed back into the diagnostic.
      expect(run.stderr).not.toContain(token);
      // No archive request: the failure precedes the transfer.
      expectRequests([checksumRequest]);
      expect(run.stderr).not.toContain("failed to extract");
      expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
      expect(run.leftoverTmpEntries).toEqual([]);
    });

    test("a well-formed checksum that the archive does not match is a mismatch, not malformed", async () => {
      serveChecksumToken("0".repeat(64));

      const env = createInstallerRunEnv();
      const existing = placeExistingBinary(env.defaultInstallDir, "demo", "existing binary\n");
      const run = await env.run(build(WITH_VERSION_CONFIG), { args: pinArgs });

      expect(run.status).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain("archive checksum mismatch");
      expect(run.stderr).not.toContain("malformed checksum");
      expect(run.stderr).not.toContain("failed to extract");
      expectRequests([checksumRequest, archiveRequest]);
      expect(readFileSync(existing, "utf8")).toBe("existing binary\n");
      expect(run.leftoverTmpEntries).toEqual([]);
    });
  },
);

/**
 * Both backends must classify a compute failure the same way. The sha256sum
 * case is the one that regresses silently: delegating the compare to
 * `sha256sum -c` passes every other test here while reporting a broken command
 * as a tampered download, on the backend nearly every Linux host selects.
 */
describe.each([
  { backend: "sha256sum", shim: "sha256sum", build: testScript },
  { backend: "shasum", shim: "shasum", build: scriptWithShasumBackend },
])("$backend backend failure classification", ({ shim, build }) => {
  test("a checksum command that cannot compute a digest is a compute failure, not a mismatch", async () => {
    const archive = buildArchive("tar.gz", [{ path: "bin/demo", content: PINNED_BINARY }]);
    const assetName = "demo_v1.0.0_linux_x86_64.tar.gz";
    server.setTaggedRelease(OWNER, REPO, "v1.0.0", {
      [CHECKSUM_FILE_NAME]: checksumRow(archive, assetName),
      [assetName]: archive,
    });

    // The checksum file carries the archive's real digest, so a mismatch is
    // impossible here: only a masked command failure could produce one. Each
    // row shims just the command its own backend runs, and selection still
    // lands on that backend either way — the shim keeps `command -v sha256sum`
    // succeeding, which is also what the rewritten script's shasum row needs.
    const env = createInstallerRunEnv({
      commandShims: { [shim]: "#!/bin/sh\nexit 1\n" },
    });
    const run = await env.run(build(WITH_VERSION_CONFIG), { args: ["--version", "v1.0.0"] });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("failed to compute archive checksum");
    expect(run.stderr).not.toContain("archive checksum mismatch");
    expect(existsSync(join(env.defaultInstallDir, "demo"))).toBe(false);
    expect(run.leftoverTmpEntries).toEqual([]);
  });
});

/**
 * Config validation rejects a leading-hyphen `binary.pathInArchive`, so the generator never emits one.
 * Overwriting the emitted constant lets these tests exercise the generated runtime's own `validate_binary_path_in_archive` guard directly, on a value the config layer would have blocked upstream.
 */
function scriptWithRawBinaryPath(config: unknown, rawPath: string): string {
  const script = testScript(config);
  const replaced = script.replace(
    /^BINARY_PATH_IN_ARCHIVE=.*$/m,
    `BINARY_PATH_IN_ARCHIVE='${rawPath}'`,
  );
  // Guard against the constant name drifting: a no-op replace would silently
  // run the original safe path and pass for the wrong reason.
  expect(replaced).not.toBe(script);
  return replaced;
}

describe("generated runtime binary-path leading-hyphen guard", () => {
  const pinArgs = ["--version", "v1.0.0"];

  test.each(["-x", "-d", "-binary"])(
    "rejects a whole-value leading hyphen (%j) before any network access",
    async (rawPath) => {
      const env = createInstallerRunEnv();
      const run = await env.run(scriptWithRawBinaryPath(WITH_VERSION_CONFIG, rawPath), {
        args: pinArgs,
      });

      expect(run.status).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain("must not start with a hyphen");
      expectRequests([]);
      expect(run.leftoverTmpEntries).toEqual([]);
    },
  );

  test("allows a hyphen that only starts a later segment and extracts bin/-binary", async () => {
    const archive = buildArchive("tar.gz", [{ path: "bin/-binary", content: PINNED_BINARY }]);
    const assetName = "demo_v1.0.0_linux_x86_64.tar.gz";
    server.setTaggedRelease(OWNER, REPO, "v1.0.0", {
      [CHECKSUM_FILE_NAME]: checksumRow(archive, assetName),
      [assetName]: archive,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(scriptWithRawBinaryPath(WITH_VERSION_CONFIG, "bin/-binary"), {
      args: pinArgs,
    });

    expect(run.stdout).toBe("");
    expect(run.status).toBe(0);
    expectInstalledBinary(env.defaultInstallDir, "demo", PINNED_BINARY);
    expect(run.leftoverTmpEntries).toEqual([]);
  });
});

describe("unsupported target simulation via uname shim", () => {
  // WITHOUT_VERSION_CONFIG publishes linux/x86_64 only, so every diagnostic here
  // reports a configured target list narrower than what the runtime recognizes.
  test("unsupported OS reports the raw uname, the recognized OS list, and the configured targets before any network access", async () => {
    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), { unameOs: "SunOS" });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      failure(
        "unsupported OS: sunos",
        "detected uname: SunOS x86_64",
        "recognized operating systems: linux, darwin",
        "configured targets: linux/x86_64",
      ),
    );
    expectRequests([]);
  });

  test("unsupported architecture reports the raw uname, the accepted values, and the configured targets before any network access", async () => {
    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), { unameArch: "mips" });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      failure(
        "unsupported architecture: mips",
        "detected uname: Linux mips",
        "recognized architectures: x86_64, aarch64",
        "recognized uname -m values: x86_64, aarch64, arm64",
        "configured targets: linux/x86_64",
      ),
    );
    expectRequests([]);
  });

  test("amd64 is not accepted as a raw uname -m value", async () => {
    // The initial runtime canonicalization mapping only recognizes the real
    // `uname -m` outputs x86_64/aarch64/arm64. `amd64` is an asset-label
    // spelling, not a runtime architecture, and must not be special-cased —
    // so it is rejected, and the diagnostic names the values that would work.
    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), { unameArch: "amd64" });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      failure(
        "unsupported architecture: amd64",
        "detected uname: Linux amd64",
        "recognized architectures: x86_64, aarch64",
        "recognized uname -m values: x86_64, aarch64, arm64",
        "configured targets: linux/x86_64",
      ),
    );
    expectRequests([]);
  });

  test("recognized but unconfigured target reports the configured targets before any network access", async () => {
    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG), {
      unameOs: "Darwin",
      unameArch: "arm64",
    });

    // "darwin/aarch64" (not "darwin/arm64") in the error proves the runtime
    // canonicalized "arm64" to "aarch64" before checking target support.
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      failure(
        "unsupported target: darwin/aarch64",
        "detected uname: Darwin arm64",
        "configured targets: linux/x86_64",
      ),
    );
    expectRequests([]);
  });

  test("diagnostics name canonical targets even when the config publishes custom asset labels", async () => {
    // CUSTOM_ARCH_LABEL_CONFIG publishes linux/x86_64 as "x64", so a diagnostic
    // that leaked the asset label would say "linux/x64" here.
    const env = createInstallerRunEnv();
    const run = await env.run(testScript(CUSTOM_ARCH_LABEL_CONFIG), {
      unameOs: "Darwin",
      unameArch: "arm64",
    });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      failure(
        "unsupported target: darwin/aarch64",
        "detected uname: Darwin arm64",
        "configured targets: linux/x86_64",
      ),
    );
    expectRequests([]);
  });
});

describe("installed binary permission mode e2e (issue #38)", () => {
  const archive = buildArchive("zip", [{ path: "demo", content: LATEST_BINARY }]);
  const assetName = "demo_linux_x86_64.zip";

  test("installed binary mode is 0755 even under a restrictive umask", async () => {
    server.setLatestRelease(OWNER, REPO, {
      [CHECKSUM_FILE_NAME]: checksumRow(archive, assetName),
      [assetName]: archive,
    });

    const env = createInstallerRunEnv();
    // A restrictive umask (0077) would strip group/world read+execute from anything relying on `cp`'s mode-preservation behavior or `chmod +x`.
    // Prepending `umask 0077` to the piped script (the shebang line that follows becomes a no-op comment) proves the explicit `chmod -- 755` in install_binary() fixes the final mode independent of umask.
    const run = await env.run(`umask 0077\n${testScript(WITHOUT_VERSION_CONFIG)}`);

    expect(run.stdout).toBe("");
    expect(run.status).toBe(0);
    expectInstalledBinary(env.defaultInstallDir, "demo", LATEST_BINARY);
  });
});

/**
 * A generated installer splits its two streams by purpose (issue #49): stdout
 * carries only what a caller explicitly asked for, so a plain install leaves it
 * empty and every progress, status, and completion message goes to stderr.
 *
 * The per-flow suites above assert an empty stdout for each case they already
 * cover; these tests pin the stderr side exactly, which is what keeps a
 * reintroduced listing or a stray print from passing as "some other line".
 */
describe("stdout / stderr separation (issue #49)", () => {
  const tarArchive = buildArchive("tar.gz", [{ path: "bin/demo", content: LATEST_BINARY }]);
  const latestAssetName = "demo_v2.0.0_linux_x86_64.tar.gz";
  const indexRow = (filename: string) => `${"0".repeat(64)}  ${filename}\n`;

  test("a latest install writes nothing to stdout and reports the whole flow on stderr", async () => {
    server.setLatestRelease(OWNER, REPO, { [CHECKSUM_FILE_NAME]: indexRow(latestAssetName) });
    server.setTaggedRelease(OWNER, REPO, "v2.0.0", {
      [CHECKSUM_FILE_NAME]: checksumRow(tarArchive, latestAssetName),
      [latestAssetName]: tarArchive,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG));

    expect(run.status).toBe(0);
    expect(run.stdout).toBe("");
    // The full expected stderr, in flow order: request progress, the resolved
    // version, and the completion message. An exact match is the assertion that
    // makes the removed temporary-directory, archive-entry, and extracted-
    // directory listings a regression rather than extra noise.
    expect(run.stderr).toBe(
      requesting(`/${OWNER}/${REPO}/releases/latest/download/${CHECKSUM_FILE_NAME}`) +
        "installerer: resolved latest version v2.0.0\n" +
        requesting(`/${OWNER}/${REPO}/releases/download/v2.0.0/${CHECKSUM_FILE_NAME}`) +
        requesting(`/${OWNER}/${REPO}/releases/download/v2.0.0/${latestAssetName}`) +
        `installed demo to ${env.defaultInstallDir}/demo\n`,
    );
  });

  test("a pinned install writes nothing to stdout and reports the whole flow on stderr", async () => {
    const pinnedAssetName = "demo_v1.0.0_linux_x86_64.tar.gz";
    const pinnedArchive = buildArchive("tar.gz", [{ path: "bin/demo", content: PINNED_BINARY }]);
    server.setTaggedRelease(OWNER, REPO, "v1.0.0", {
      [CHECKSUM_FILE_NAME]: checksumRow(pinnedArchive, pinnedAssetName),
      [pinnedAssetName]: pinnedArchive,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG), { args: ["--version", "v1.0.0"] });

    expect(run.status).toBe(0);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      requesting(`/${OWNER}/${REPO}/releases/download/v1.0.0/${CHECKSUM_FILE_NAME}`) +
        requesting(`/${OWNER}/${REPO}/releases/download/v1.0.0/${pinnedAssetName}`) +
        `installed demo to ${env.defaultInstallDir}/demo\n`,
    );
  });

  test("an install that fails mid-flow writes nothing to stdout and reports the error on stderr", async () => {
    // Extraction is reached and fails there, so this covers the deepest point
    // the install flow used to print from.
    const archiveWithoutBinary = buildArchive("tar.gz", [
      { path: "README", content: "no binary here\n" },
    ]);
    server.setTaggedRelease(OWNER, REPO, "v1.0.0", {
      [CHECKSUM_FILE_NAME]: checksumRow(archiveWithoutBinary, "demo_v1.0.0_linux_x86_64.tar.gz"),
      "demo_v1.0.0_linux_x86_64.tar.gz": archiveWithoutBinary,
    });

    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITH_VERSION_CONFIG), { args: ["--version", "v1.0.0"] });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      requesting(`/${OWNER}/${REPO}/releases/download/v1.0.0/${CHECKSUM_FILE_NAME}`) +
        requesting(`/${OWNER}/${REPO}/releases/download/v1.0.0/demo_v1.0.0_linux_x86_64.tar.gz`) +
        failure("archive entry not found: bin/demo"),
    );
    // Named explicitly as well as covered by the exact match above: these are
    // the three listings the install flow no longer prints, and the archive
    // holds an entry (README) whose name a listing would have exposed.
    expect(run.stderr).not.toContain("downloaded files:");
    expect(run.stderr).not.toContain("archive entries:");
    expect(run.stderr).not.toContain("extracted files:");
    expect(run.stderr).not.toContain("README");
  });
});

/**
 * Options a user invokes to be shown something put their result on stdout and
 * keep stderr for diagnostics (issue #49) — the inverse of the install flow.
 */
describe("explicit display and query options (issue #49)", () => {
  test("--help writes the usage text to stdout and nothing to stderr", async () => {
    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), { args: ["--help"] });

    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("usage: ");
    expect(run.stdout).toContain("--check-requirements    Check whether runtime requirements");
    expectRequests([]);
  });

  test("--requirements writes the requirement list to stdout and nothing to stderr", async () => {
    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), { args: ["--requirements"] });

    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("Runtime requirements for this installer:");
    expect(run.stdout).toContain("- curl: Downloads release files from GitHub release assets.");
    expectRequests([]);
  });

  test("--check-requirements writes the check result to stdout and nothing to stderr", async () => {
    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), {
      args: ["--check-requirements"],
    });

    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("Checking runtime requirements...");
    expect(run.stdout).toContain("ok: curl");
    expect(run.stdout).toContain("All checkable requirements are satisfied.");
    expectRequests([]);
  });

  test("a non-zero --check-requirements still writes its result to stdout", async () => {
    const env = createInstallerRunEnv();
    const run = await env.run(scriptWithMissingCheckedRequirement(WITHOUT_VERSION_CONFIG), {
      args: ["--check-requirements"],
    });

    // The exit status reports the verdict; the result the option was asked for
    // stays on stdout rather than being demoted to a diagnostic.
    expect(run.status).not.toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("missing: cut");
    expect(run.stdout).toContain("Some checkable requirements are missing.");
    expectRequests([]);
  });
});

/**
 * Rewrites one `--check-requirements` probe to a command name no host provides.
 * A PATH shim cannot express this: it can add a command, never hide one from
 * `command -v`. Only the probe is rewritten — the pre-install gate uses
 * `require_command`, a different construct — so the install flow is untouched.
 */
function scriptWithMissingCheckedRequirement(config: unknown): string {
  const script = testScript(config);
  const probe = "command -v 'cut' >/dev/null 2>&1";
  // A second occurrence would mean the gate shares this text, and the rewrite
  // would silently change what the install flow requires too.
  expect(script.split(probe).length - 1).toBe(1);
  return script.replace(probe, "command -v 'installerer-absent-command' >/dev/null 2>&1");
}

/**
 * Appends a probe in place of `main "$@"`, so the functions whose stdout is
 * their return value can be called the way the runtime calls them. The captured
 * values are written to a file rather than printed, leaving the process's own
 * stdout free to be asserted empty.
 */
function scriptWithInternalDataProbe(config: unknown): string {
  const script = testScript(config);
  const invocation = 'main "$@"\n';
  // A renamed entry point would leave the probe unreachable and the run empty.
  expect(script.endsWith(invocation)).toBe(true);

  return `${script.slice(0, -invocation.length)}probe_target=$(detect_target)
probe_status=$?
probe_label=$(resolve_asset_arch_label linux x86_64)
printf '%s|%s|%s\\n' "$probe_target" "$probe_label" "$probe_status" > "$HOME/probe.out"
`;
}

/**
 * `detect_target()` and `resolve_asset_arch_label()` are outside the stdout
 * policy: their stdout is a return value, consumed by the `$(...)` in their
 * caller (issue #49). What the policy does require is that it stops there —
 * neither the value nor a diagnostic may reach the process's stdout.
 */
describe("internal data output (issue #49)", () => {
  function readProbe(env: { home: string }): string {
    return readFileSync(join(env.home, "probe.out"), "utf8");
  }

  test("command substitution receives the values, and none of them reach the process's stdout", async () => {
    // CUSTOM_ARCH_LABEL_CONFIG publishes x86_64 as "x64", so the captured label
    // is the configured one rather than the canonical architecture echoed back.
    const env = createInstallerRunEnv();
    const run = await env.run(scriptWithInternalDataProbe(CUSTOM_ARCH_LABEL_CONFIG));

    expect(run.status).toBe(0);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe("");
    expect(readProbe(env)).toBe("linux x86_64|x64|0\n");
  });

  test("a failing detect_target reports on stderr and leaves the captured value empty", async () => {
    const env = createInstallerRunEnv();
    const run = await env.run(scriptWithInternalDataProbe(CUSTOM_ARCH_LABEL_CONFIG), {
      unameOs: "SunOS",
    });

    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      failure(
        "unsupported OS: sunos",
        "detected uname: SunOS x86_64",
        "recognized operating systems: linux, darwin",
        "configured targets: linux/x86_64",
      ),
    );
    // The diagnostic went to stderr, so the substitution captured nothing: a
    // caller reading the value never sees a failure message as data.
    expect(readProbe(env)).toBe("|x64|1\n");
  });
});

/**
 * An option the runtime could not act on produces no result, so stdout stays
 * empty and the whole diagnostic — including the usage text an unknown option
 * prints — goes to stderr (issue #49).
 */
describe("option error streams (issue #49)", () => {
  test("an unknown option prints usage and the error to stderr, and nothing to stdout", async () => {
    const env = createInstallerRunEnv();
    const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), { args: ["--nope"] });

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("usage: ");
    expect(run.stderr).toEndWith(failure("unknown argument: --nope"));
    expectRequests([]);
  });

  // Exact stderr, so the absence of the usage text is asserted rather than
  // merely unobserved: an option given without its value is recognized, so it
  // reports the error alone, unlike the unknown-option case above.
  test.each(["--version", "--install-dir"])(
    "%s without a value prints the error to stderr, and nothing to stdout",
    async (option) => {
      const env = createInstallerRunEnv();
      const run = await env.run(testScript(WITHOUT_VERSION_CONFIG), { args: [option] });

      expect(run.status).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toBe(failure(`${option} requires a value`));
      expectRequests([]);
    },
  );
});
