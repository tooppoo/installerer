import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";

/**
 * Harness for generated-installer runtime e2e tests (issue #13).
 *
 * The test-only URL base seam lives entirely here: production
 * `generateInstaller` output is taken as-is and its GitHub Release base URL
 * is rewritten to the local fixture server as a test-build transformation.
 * Nothing in src/ or the user-facing JSON config can influence the base URL.
 */

const GITHUB_BASE_URL = "https://github.com";

/**
 * Rewrites the GitHub Release base URL of a generated installer to the local
 * fixture server. Asserts the production script contains exactly the URL
 * constructions the generator is known to emit (6 for a {version} archive
 * template — checksum-index fetch, tag-specific refetch, and pinned install
 * each contribute their own URLs — 5 without {version} — including the one
 * reference in the effective-config metadata comment's generator.sourceUrl
 * field) and that no GitHub reference survives the rewrite, so a test run
 * can never silently fall through to the real network.
 */
export function rewriteBaseUrlForTest(script: string, baseUrl: string): string {
  const occurrences = script.split(GITHUB_BASE_URL).length - 1;
  expect([5, 6]).toContain(occurrences);

  const rewritten = script.replaceAll(GITHUB_BASE_URL, baseUrl);
  expect(rewritten).not.toContain(GITHUB_BASE_URL);
  expect(rewritten).not.toContain("github.com");
  return rewritten;
}

/** Lowercase SHA-256 hex digest, as a checksum file publishes it. */
export function sha256Hex(bytes: Uint8Array): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  return hasher.digest("hex");
}

/** `<sha256>  <filename>` rows, matching the documented checksum contract. */
export function checksumRow(archiveBytes: Uint8Array, filename: string): string {
  return `${sha256Hex(archiveBytes)}  ${filename}\n`;
}

export type ArchiveEntry = {
  path: string;
  /** Regular-file content. Omit when `symlinkTo` or `fifo` selects another entry type. */
  content?: string;
  /** Stores the entry as a symlink to this target instead of as a regular file. */
  symlinkTo?: string;
  /**
   * Hard-links the entry to an earlier entry's staged file, named by that
   * entry's `path`. `tar` stores whichever of the two it reaches first as an
   * ordinary file and the rest as links to it.
   */
  hardlinkTo?: string;
  /** Stores the entry as a FIFO instead of as a regular file. */
  fifo?: boolean;
};

/** Creates the on-disk object that `tar`/`zip` then stores as one archive entry. */
function stageEntry(stageDir: string, entry: ArchiveEntry, staged: Map<string, string>): void {
  const filePath = join(stageDir, entry.path);
  mkdirSync(join(filePath, ".."), { recursive: true });
  staged.set(entry.path, filePath);

  if (entry.symlinkTo !== undefined) {
    symlinkSync(entry.symlinkTo, filePath);
    return;
  }

  if (entry.hardlinkTo !== undefined) {
    const target = staged.get(entry.hardlinkTo);
    if (target === undefined) {
      throw new Error(`hardlinkTo must name an earlier entry, got ${entry.hardlinkTo}`);
    }
    linkSync(target, filePath);
    return;
  }

  if (entry.fifo) {
    // No Node API creates a FIFO, and `zip` has no way to store one, so this
    // entry type is tar.gz-only by construction.
    const mkfifo = spawnSync("mkfifo", ["--", filePath], { encoding: "utf8" });
    if (mkfifo.status !== 0) {
      throw new Error(`failed to create fixture FIFO ${entry.path}: ${mkfifo.stderr}`);
    }
    return;
  }

  writeFileSync(filePath, entry.content ?? "");
  chmodSync(filePath, 0o755);
}

/**
 * Builds a tar.gz or zip fixture archive with the same CLI tools the runtime
 * extracts with, so entry types are stored exactly as those tools store them.
 *
 * Each entry is staged in its own directory and handed to `tar` behind its own
 * `-C`, which is what lets a fixture repeat one path with different content per
 * entry (issue #39). `zip` has no equivalent — it stages every entry in one
 * directory and collapses a repeated path — so a duplicate-entry zip comes from
 * `buildZipWithDuplicateEntries` instead.
 */
export function buildArchive(format: "tar.gz" | "zip", entries: ArchiveEntry[]): Uint8Array {
  const workDir = mkdtempSync(join(tmpdir(), "installerer-e2e-archive-"));

  try {
    const archivePath = join(workDir, format === "tar.gz" ? "fixture.tar.gz" : "fixture.zip");
    const staged = new Map<string, string>();
    let command;

    if (format === "tar.gz") {
      const operands = entries.flatMap((entry, index) => {
        const stageDir = join(workDir, "stage", String(index));
        stageEntry(stageDir, entry, staged);
        return ["-C", stageDir, entry.path];
      });
      command = spawnSync("tar", ["-czf", archivePath, ...operands], { encoding: "utf8" });
    } else {
      const stageDir = join(workDir, "stage");
      for (const entry of entries) {
        stageEntry(stageDir, entry, staged);
      }
      // -y stores a symlink as a symlink entry; the default follows it and
      // stores its target's content, which would erase the case under test.
      command = spawnSync("zip", ["-qy", archivePath, ...entries.map((entry) => entry.path)], {
        cwd: stageDir,
        encoding: "utf8",
      });
    }

    if (command.status !== 0) {
      throw new Error(`failed to build ${format} fixture archive: ${command.stderr}`);
    }

    return new Uint8Array(readFileSync(archivePath));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Writes a zip whose central directory lists `path` once per entry in
 * `contents`, which no invocation of the `zip` command can produce.
 *
 * Entries are stored uncompressed so the archive stays a plain byte layout with
 * no deflate stream to keep in sync: `unzip` reads the same central directory
 * either way, and these fixtures exist to be listed and rejected, not to
 * exercise compression.
 */
export function buildZipWithDuplicateEntries(path: string, contents: string[]): Uint8Array {
  const encoder = new TextEncoder();
  const name = encoder.encode(path);
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const content of contents) {
    const data = encoder.encode(content);
    const crc = crc32(data);

    const local = new DataView(new ArrayBuffer(30 + name.length));
    local.setUint32(0, 0x04034b50, true); // local file header signature
    local.setUint16(4, 20, true); // version needed to extract
    local.setUint16(8, 0, true); // compression method: stored
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); // compressed size
    local.setUint32(22, data.length, true); // uncompressed size
    local.setUint16(26, name.length, true);
    const localBytes = new Uint8Array(local.buffer);
    localBytes.set(name, 30);

    const central = new DataView(new ArrayBuffer(46 + name.length));
    central.setUint32(0, 0x02014b50, true); // central directory header signature
    central.setUint16(4, 20, true); // version made by
    central.setUint16(6, 20, true); // version needed to extract
    central.setUint16(10, 0, true); // compression method: stored
    central.setUint32(16, crc, true);
    central.setUint32(20, data.length, true); // compressed size
    central.setUint32(24, data.length, true); // uncompressed size
    central.setUint16(28, name.length, true);
    // External attributes hold the Unix mode in the high 16 bits. Multiplying
    // rather than shifting keeps the value in range: `<< 16` would overflow
    // int32 and land on a negative number.
    central.setUint32(38, 0o100755 * 0x10000, true);
    central.setUint32(42, offset, true); // relative offset of local header
    const centralBytes = new Uint8Array(central.buffer);
    centralBytes.set(name, 46);

    locals.push(localBytes, data);
    centrals.push(centralBytes);
    offset += localBytes.length + data.length;
  }

  const centralSize = centrals.reduce((total, record) => total + record.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); // end of central directory signature
  end.setUint16(8, contents.length, true); // entries on this disk
  end.setUint16(10, contents.length, true); // entries total
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true); // central directory offset

  return concatBytes([...locals, ...centrals, new Uint8Array(end.buffer)]);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((size, chunk) => size + chunk.length, 0);
  const result = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    result.set(chunk, position);
    position += chunk.length;
  }
  return result;
}

export type InstallerRunOptions = {
  args?: string[];
  /** Simulated `uname -s` output; defaults to Linux so runs are host-independent. */
  unameOs?: string;
  /** Simulated `uname -m` output. */
  unameArch?: string;
};

export type InstallerRunResult = {
  status: number;
  stdout: string;
  stderr: string;
  /** Entries left under the test-owned TMPDIR after the run; empty means the runtime cleaned up. */
  leftoverTmpEntries: string[];
};

export type InstallerRunEnv = {
  /** Test-owned HOME for this run environment. */
  home: string;
  /** Where `defaults.installDir = "$HOME/.local/bin"` resolves to. */
  defaultInstallDir: string;
  /** Test-owned TMPDIR parent handed to the installer process. */
  tmpParent: string;
  run(script: string, options?: InstallerRunOptions): Promise<InstallerRunResult>;
};

export type InstallerRunEnvOptions = {
  /**
   * Extra `command name -> shell script body` PATH shims. They are written
   * alongside the `uname` shim into the directory prepended to PATH, so they
   * shadow the host's real command — the only way to make a command the
   * runtime already selected behave differently (for example, fail).
   */
  commandShims?: Record<string, string>;
};

/**
 * Creates an isolated run environment and returns a runner that executes a
 * (rewritten) installer script as a real `sh` process.
 *
 * A PATH shim replaces `uname` so OS/arch detection is simulated instead of
 * depending on the CI host. HOME and TMPDIR point at fresh test-owned
 * directories so the default install dir and temporary-directory cleanup are
 * observable, and tests can pre-place files (for example an existing binary)
 * before running.
 */
export function createInstallerRunEnv(options: InstallerRunEnvOptions = {}): InstallerRunEnv {
  const runDir = mkdtempSync(join(tmpdir(), "installerer-e2e-run-"));
  const home = join(runDir, "home");
  const tmpParent = join(runDir, "tmp");
  const shimDir = join(runDir, "shim");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmpParent, { recursive: true });
  mkdirSync(shimDir, { recursive: true });

  const unameShim = `#!/bin/sh
case "$1" in
  -s) printf '%s\\n' "\${FAKE_UNAME_S:?}" ;;
  -m) printf '%s\\n' "\${FAKE_UNAME_M:?}" ;;
  *) printf 'uname shim: unsupported flag %s\\n' "$1" >&2; exit 1 ;;
esac
`;
  writeFileSync(join(shimDir, "uname"), unameShim);
  chmodSync(join(shimDir, "uname"), 0o755);

  for (const [command, body] of Object.entries(options.commandShims ?? {})) {
    writeFileSync(join(shimDir, command), body);
    chmodSync(join(shimDir, command), 0o755);
  }

  return {
    home,
    defaultInstallDir: join(home, ".local", "bin"),
    tmpParent,
    // The installer talks to the in-process fixture server, so the child must
    // run asynchronously: a spawnSync would block the event loop and deadlock
    // every curl request against Bun.serve.
    async run(script, options = {}) {
      const child = Bun.spawn(["sh", "-s", "--", ...(options.args ?? [])], {
        stdin: new TextEncoder().encode(script),
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          PATH: `${shimDir}:${process.env.PATH ?? ""}`,
          HOME: home,
          TMPDIR: tmpParent,
          FAKE_UNAME_S: options.unameOs ?? "Linux",
          FAKE_UNAME_M: options.unameArch ?? "x86_64",
        },
      });
      const [stdout, stderr, status] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);

      return {
        status,
        stdout,
        stderr,
        leftoverTmpEntries: readdirSync(tmpParent),
      };
    },
  };
}
