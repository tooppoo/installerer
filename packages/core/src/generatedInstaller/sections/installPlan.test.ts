import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { validateInstallerConfig } from "../../installerConfig";
import { generateInstaller } from "../../installerGenerator";

/**
 * These run the generated runtime under a real `sh` with `uname` and `curl`
 * shims on `PATH`, so no network access or host-target dependency reaches the
 * assertions. The `{version}` and versionless configs differ only in the
 * archive filename template, which is the single input that decides whether a
 * latest plan resolves a release tag (issue #59).
 */
const baseConfig = {
  owner: "tooppoo",
  repo: "rellog",
  binary: { name: "rellog", pathInArchive: "bin/rellog" },
  checksum: { fileName: "checksums.txt", algorithm: "sha256" },
  targets: [{ os: "linux", arch: "x86_64" }],
};

function generateScript(nameTemplate: string): string {
  const result = validateInstallerConfig({
    ...baseConfig,
    archive: { format: "tar.gz", nameTemplate, osCase: "lowercase" },
  });
  if (!result.ok) {
    throw new Error("config should be valid");
  }
  return generateInstaller(result.config);
}

const withVersionScript = generateScript("{repo}_{version}_{os}_{arch}.tar.gz");
const versionlessScript = generateScript("{repo}_{os}_{arch}.tar.gz");

type Workspace = {
  root: string;
  installDir: string;
  installPath: string;
};

/**
 * A workspace whose `curl` shim serves `served/<url path>` and appends every
 * requested URL to `curl.log`, so "no request was made" is observable as the
 * log's absence rather than as an assertion that happened not to look.
 */
function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "installerer-dry-run-"));
  const shimDir = path.join(root, "shim");
  const latestDir = path.join(root, "served/tooppoo/rellog/releases/latest/download");
  mkdirSync(shimDir, { recursive: true });
  mkdirSync(latestDir, { recursive: true });
  mkdirSync(path.join(root, "bin"), { recursive: true });
  mkdirSync(path.join(root, "tmp"), { recursive: true });

  writeFileSync(
    path.join(shimDir, "curl"),
    `#!/bin/sh
set -u
url=; out=
while [ "$#" -gt 0 ]; do
  case "$1" in
    -fsSL) shift ;;
    -o) out=$2; shift 2 ;;
    *) url=$1; shift ;;
  esac
done
printf '%s\\n' "$url" >> curl.log
src="served/\${url#https://github.com/}"
[ -f "$src" ] || exit 22
if [ -n "$out" ]; then cp -- "$src" "$out"; else cat -- "$src"; fi
`,
    { mode: 0o755 },
  );
  writeFileSync(
    path.join(shimDir, "uname"),
    `#!/bin/sh
case "\${1:-}" in
  -s) echo Linux ;;
  -m) echo x86_64 ;;
esac
`,
    { mode: 0o755 },
  );
  // An index row only needs a matching filename; its digest is never read
  // during tag resolution.
  writeFileSync(
    path.join(latestDir, "checksums.txt"),
    `${"0".repeat(64)}  rellog_v2.0.0_linux_x86_64.tar.gz\n`,
  );

  return { root, installDir: "bin", installPath: path.join(root, "bin", "rellog") };
}

function run(script: string, workspace: Workspace, args: string[]) {
  return spawnSync("sh", ["-s", "--", "--install-dir", workspace.installDir, ...args], {
    input: script,
    encoding: "utf8",
    cwd: workspace.root,
    env: {
      ...process.env,
      PATH: `${path.join(workspace.root, "shim")}:${process.env.PATH ?? ""}`,
      TMPDIR: path.join(workspace.root, "tmp"),
    },
  });
}

/** Parses the plan's `field: value` lines, which is also what pins their order. */
function planFields(stdout: string): Map<string, string> {
  const lines = stdout.split("\n");
  expect(lines[0]).toBe("Install plan");
  expect(lines[1]).toBe("");

  const fields = new Map<string, string>();
  for (const line of lines.slice(2)) {
    if (line.length === 0) {
      continue;
    }
    const separator = line.indexOf(": ");
    expect(separator).toBeGreaterThan(0);
    fields.set(line.slice(0, separator), line.slice(separator + 2));
  }
  return fields;
}

const PLAN_FIELD_ORDER = [
  "release source",
  "requested version",
  "resolved version",
  "target",
  "asset architecture label",
  "archive asset",
  "checksum index URL",
  "checksum URL",
  "archive URL",
  "install path",
  "destination status",
  "planned action",
  "network access during dry-run",
];

describe("--dry-run install plan", () => {
  test("a pinned dry-run resolves the whole plan without any network access", () => {
    const workspace = createWorkspace();

    const result = run(withVersionScript, workspace, ["--version", "v1.0.0", "--dry-run"]);

    expect(result.status).toBe(0);
    const fields = planFields(result.stdout);
    expect([...fields.keys()]).toEqual(PLAN_FIELD_ORDER);
    expect(fields.get("release source")).toBe("pinned");
    expect(fields.get("requested version")).toBe("v1.0.0");
    expect(fields.get("resolved version")).toBe("v1.0.0");
    expect(fields.get("target")).toBe("linux/x86_64");
    expect(fields.get("archive asset")).toBe("rellog_v1.0.0_linux_x86_64.tar.gz");
    expect(fields.get("checksum index URL")).toBe("not used");
    expect(fields.get("archive URL")).toBe(
      "https://github.com/tooppoo/rellog/releases/download/v1.0.0/rellog_v1.0.0_linux_x86_64.tar.gz",
    );
    expect(fields.get("network access during dry-run")).toBe("none");
    expect(existsSync(path.join(workspace.root, "curl.log"))).toBe(false);
  });

  test("a versionless latest dry-run reports the tag as unresolved by design, not as missing", () => {
    const workspace = createWorkspace();

    const result = run(versionlessScript, workspace, ["--dry-run"]);

    expect(result.status).toBe(0);
    const fields = planFields(result.stdout);
    expect(fields.get("release source")).toBe("latest");
    expect(fields.get("requested version")).toBe("none");
    expect(fields.get("resolved version")).toBe("not resolved by design");
    expect(fields.get("checksum index URL")).toBe("not used");
    expect(fields.get("checksum URL")).toBe(
      "https://github.com/tooppoo/rellog/releases/latest/download/checksums.txt",
    );
    expect(fields.get("network access during dry-run")).toBe("none");
    expect(existsSync(path.join(workspace.root, "curl.log"))).toBe(false);
  });

  test("a {version} latest dry-run resolves the tag from the checksum index", () => {
    const workspace = createWorkspace();

    const result = run(withVersionScript, workspace, ["--dry-run"]);

    expect(result.status).toBe(0);
    const fields = planFields(result.stdout);
    expect(fields.get("resolved version")).toBe("v2.0.0");
    expect(fields.get("checksum index URL")).toBe(
      "https://github.com/tooppoo/rellog/releases/latest/download/checksums.txt",
    );
    // The tag-specific URLs are constructed but never requested.
    expect(fields.get("checksum URL")).toBe(
      "https://github.com/tooppoo/rellog/releases/download/v2.0.0/checksums.txt",
    );
    expect(fields.get("network access during dry-run")).toBe("checksum-index-only");
    // Exact, so the tag-specific URLs above are asserted to have been built
    // without being requested.
    expect(readFileSync(path.join(workspace.root, "curl.log"), "utf8")).toBe(
      "https://github.com/tooppoo/rellog/releases/latest/download/checksums.txt\n",
    );
  });

  test("the resolved plan is reported on stdout and every diagnostic on stderr", () => {
    const workspace = createWorkspace();

    const result = run(withVersionScript, workspace, ["--dry-run"]);

    expect(result.stdout).toStartWith("Install plan\n");
    expect(result.stderr).toContain(
      "installerer: requesting https://github.com/tooppoo/rellog/releases/latest/download/checksums.txt",
    );
    expect(result.stderr).toContain("installerer: resolved latest version v2.0.0");
    expect(result.stderr).not.toContain("Install plan");
  });
});

describe("--dry-run destination inspection", () => {
  test("an absent destination is planned as a create", () => {
    const workspace = createWorkspace();

    const result = run(withVersionScript, workspace, ["--version", "v1.0.0", "--dry-run"]);

    expect(result.status).toBe(0);
    const fields = planFields(result.stdout);
    expect(fields.get("install path")).toBe("bin/rellog");
    expect(fields.get("destination status")).toBe("absent");
    expect(fields.get("planned action")).toBe("create");
  });

  test("an existing regular file is planned as a replace", () => {
    const workspace = createWorkspace();
    writeFileSync(workspace.installPath, "#!/bin/sh\n");

    const result = run(withVersionScript, workspace, ["--version", "v1.0.0", "--dry-run"]);

    expect(result.status).toBe(0);
    const fields = planFields(result.stdout);
    expect(fields.get("destination status")).toBe("regular-file");
    expect(fields.get("planned action")).toBe("replace");
  });

  test.each([
    // A dangling link, so `[ -e ]` is false for it: the symlink test has to run
    // first or this would be reported as absent.
    ["symlink", (target: string) => symlinkSync("/installerer-nonexistent", target)],
    ["directory", (target: string) => mkdirSync(target)],
  ] as const)("an existing %s is rejected, and the plan is still printed", (status, create) => {
    const workspace = createWorkspace();
    create(workspace.installPath);

    const result = run(withVersionScript, workspace, ["--version", "v1.0.0", "--dry-run"]);

    // The verdict is the exit status; the result the caller asked for is not
    // demoted to a diagnostic because of it (issue #49).
    expect(result.status).toBe(1);
    const fields = planFields(result.stdout);
    expect(fields.get("destination status")).toBe(status);
    expect(fields.get("planned action")).toBe("reject");
    expect(result.stderr).toContain(
      "installerer: install target is not a regular file: bin/rellog",
    );
    expect(result.stderr).toContain(`destination status: ${status}`);
  });
});

describe("--dry-run option combinations", () => {
  test.each(["--requirements", "--check-requirements"])(
    "%s is refused together with --dry-run",
    (option) => {
      const workspace = createWorkspace();

      const result = spawnSync("sh", ["-s", "--", "--dry-run", option], {
        input: withVersionScript,
        encoding: "utf8",
        cwd: workspace.root,
      });

      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(
        "--requirements/--check-requirements must not be combined with --version/--install-dir/--dry-run",
      );
    },
  );

  test("an unresolvable target is rejected before any plan is printed", () => {
    const workspace = createWorkspace();
    writeFileSync(
      path.join(workspace.root, "shim", "uname"),
      '#!/bin/sh\ncase "${1:-}" in\n  -s) echo SunOS ;;\n  -m) echo x86_64 ;;\nesac\n',
      { mode: 0o755 },
    );

    const result = run(withVersionScript, workspace, ["--dry-run"]);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("installerer: unsupported OS: sunos");
  });

  test("an unsafe --version is rejected before any plan is printed", () => {
    const workspace = createWorkspace();

    const result = run(withVersionScript, workspace, ["--version", "../evil", "--dry-run"]);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("installerer: --version must be a valid Git tag");
  });
});

describe("--dry-run runtime dependencies", () => {
  test("a missing archive extraction command does not stop a dry-run", () => {
    const workspace = createWorkspace();
    // `command -v` cannot be made to fail through PATH — a shim can add a
    // command, never hide one — so the probe is rewritten to a name no host
    // provides. Only the extraction dependency is renamed, so the dry-run path
    // is otherwise untouched.
    const patched = withVersionScript.replace(
      "require_command 'tar'",
      "require_command 'installerer-absent-tar'",
    );

    const dryRun = run(patched, workspace, ["--version", "v1.0.0", "--dry-run"]);
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).toStartWith("Install plan\n");

    // The same installer refuses the actual install, so the dry-run's tolerance
    // is scoped to what a dry-run performs rather than dropping the gate.
    const install = run(patched, workspace, ["--version", "v1.0.0"]);
    expect(install.status).toBe(1);
    expect(install.stderr).toContain("installerer: installerer-absent-tar is required");
  });
});
