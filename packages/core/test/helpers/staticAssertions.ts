import { expect } from "bun:test";
import type { ArchiveFormat } from "../../src/archiveTemplate";

export type GeneratedInstallerExpectation = {
  archiveFormat: ArchiveFormat;
  hasVersionPlaceholder: boolean;
};

/**
 * Static assertions over the emitted installer text. These are intentionally
 * string/regex scans of the generator's known output structure — not general
 * shell parsing — so they stay machine-checkable where snapshot review alone
 * could miss a forbidden construct (issue #10).
 */
export function assertGeneratedInstallerContract(
  script: string,
  expectation: GeneratedInstallerExpectation,
): void {
  assertForbiddenConstructsAbsent(script);
  assertNetworkBoundary(script);
  assertRuntimeStructure(script);
  assertDiagnosticStreams(script);
  assertChecksumVerification(script);
  assertRemoteLocalSeparation(script);
  assertArchiveEntryValidation(script);
  assertArchiveFormat(script, expectation.archiveFormat);
  assertVersionFlow(script, expectation.hasVersionPlaceholder);
}

function assertForbiddenConstructsAbsent(script: string): void {
  // eval as a shell word, not substrings such as "retrieval".
  expect(script).not.toMatch(/\beval\b/);
  // The MVP verifies checksums only; cosign must not be emitted.
  expect(script).not.toMatch(/cosign/i);
  expect(script).not.toMatch(/\bfetch\s*\(/);
  expect(script).not.toMatch(/\bXMLHttpRequest\b/);
}

function assertNetworkBoundary(script: string): void {
  expect(script).not.toContain("api.github.com");
  expect(script).not.toContain("raw.githubusercontent.com");
  expect(script).not.toContain("gist.githubusercontent.com");

  // The leading disclaimer is a human-readable comment block, not executable
  // shell: it links to the project's homepage, which is not a release asset
  // download URL. Exclude comment lines from the allowlist scan below so the
  // boundary check stays scoped to network access the script can actually
  // perform.
  const codeLines = script
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

  // Allowlist, not blanket URL rejection: every URL literal or URL
  // construction fragment must target GitHub Release asset downloads.
  const urls = codeLines.match(/https?:\/\/[^\s"']+/g) ?? [];
  expect(urls.length).toBeGreaterThan(0);
  for (const url of urls) {
    expect(url).toStartWith("https://github.com/");
    expect(url).toMatch(/\/releases\/(latest\/download|download)\//);
  }

  // Every scheme occurrence must have been captured by the URL scan above,
  // so no second URL construction path can hide behind string assembly.
  expect(codeLines.split("://").length - 1).toBe(urls.length);
}

/**
 * The only functions allowed to write to the process's stdout, and why (issue
 * #49). Two different reasons are listed together because the rule they share
 * is the same one: a plain install must leave stdout empty.
 *
 * `usage` / `print_requirements` / `check_requirements` / `print_install_plan`
 * are the results of the explicit display and query options, which a caller
 * asked for. Every other entry is an internal helper whose stdout is its
 * return value, consumed by a `$(...)` in its caller and therefore never
 * reaching the process's stdout.
 */
const STDOUT_WRITING_FUNCTIONS = new Set([
  "usage",
  "print_requirements",
  "check_requirements",
  "print_install_plan",
  "url_encode_segment",
  "resolve_expected_release_tag",
  "resolve_install_dir",
  "detect_target",
  "resolve_asset_arch_label",
  "render_archive_asset_name",
  "render_archive_asset_name_prefix",
  "render_archive_asset_name_suffix",
]);

/**
 * Blanks out quoted segments so shell syntax can be looked for in what is left.
 * The generated script never escapes a quote inside a quoted string, so a
 * non-greedy match to the next quote of the same kind ends where the shell ends
 * it.
 */
function withoutQuotedText(line: string): string {
  return line.replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""');
}

/** Splits the script into its top-level `name() { ... }` bodies. */
function topLevelFunctions(script: string): Map<string, string> {
  const functions = new Map<string, string>();
  for (const match of script.matchAll(/^(\w+)\(\) \{\n([\s\S]*?)\n\}$/gm)) {
    const [, name, body] = match;
    if (name !== undefined && body !== undefined) {
      functions.set(name, body);
    }
  }
  return functions;
}

/**
 * A normal install must expose an empty stdout, so every non-error message is
 * routed through `log` and the directory / archive listings are gone (issue
 * #49). The e2e suite is what proves the resulting streams, by running a real
 * `sh`; this scan only catches a reintroduced `printf` or `ls` at generation
 * time, on configs no runtime test happens to cover.
 */
function assertDiagnosticStreams(script: string): void {
  expect(script).toContain(`log() {
  printf '%s\\n' "$*" >&2
}`);

  const functions = topLevelFunctions(script);
  // A renamed or restructured helper would otherwise empty the scan below and
  // pass for the wrong reason. Only unconditionally emitted names are demanded:
  // `resolve_expected_release_tag` exists for `{version}` templates alone.
  for (const name of ["main", "usage", "detect_target", "execute_install_plan"]) {
    expect([...functions.keys()]).toContain(name);
  }

  for (const [name, body] of functions) {
    if (STDOUT_WRITING_FUNCTIONS.has(name)) {
      continue;
    }
    for (const line of withoutComments(body).split("\n")) {
      // A `printf` reaches stdout only when it starts a command and neither
      // redirects nor feeds a pipeline. The generated runtime also uses
      // `printf` as a string operation inside `$(...)` and as a pipeline
      // source, and neither of those leaves the function.
      //
      // The `|` and `>` are looked for outside quoted text, so a message that
      // merely contains one is still scanned rather than silently exempted.
      const shellSyntax = withoutQuotedText(line);
      if (/^\s*printf\s/.test(line) && !shellSyntax.includes("|") && !shellSyntax.includes(">")) {
        throw new Error(`Unredirected printf in ${name}(): ${line}`);
      }
    }
  }

  // The temporary directory, archive entry, and extracted directory listings
  // are removed from the install flow rather than redirected: they are
  // unbounded output no normal install needs.
  expect(withoutComments(script)).not.toMatch(/^\s*ls\s/m);
}

function assertRuntimeStructure(script: string): void {
  expect(script).toStartWith("#!/bin/sh");
  expect(script.trimEnd()).toEndWith('main "$@"');
  expect(script).toContain("\nmain() {");
  expect(script).toContain("\nresolve_install_plan() {");
  expect(script).toContain("\nvalidate_install_plan() {");
  expect(script).toContain("\nprint_install_plan() {");
  expect(script).toContain("\nexecute_install_plan() {");

  // main owns dispatch, and both release sources reach the same resolver:
  // --version present -> pinned, absent -> latest (issue #59).
  expect(script).toContain(
    `  if [ -n "$version" ]; then
    release_source=pinned
  else
    release_source=latest
  fi`,
  );

  // --dry-run stops after the plan is resolved, validated, and printed, so no
  // branch of it can reach the download, extraction, or placement steps.
  expect(script).toContain(
    `  if [ "$saw_dry_run" -eq 1 ]; then
    print_install_plan
    validate_install_plan
    exit 0
  fi

  execute_install_plan`,
  );
  assertDryRunSideEffectFreedom(script);

  // --version latest is rejected as exact lowercase "latest"; other casings
  // fall through to ordinary Git tag validation instead of the special case.
  // Configured asset names (e.g. a LATEST_VERSION version file) legitimately
  // contain these strings, so config assignment lines and the human-readable
  // effective-config comment block are excluded and the guard applies to the
  // runtime logic lines only.
  expect(script).toContain('[ "$version" != "latest" ] || fail');
  const logicLines = script
    .split("\n")
    .filter((line) => !/^[A-Z_]+='/.test(line))
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  expect(logicLines).not.toContain("Latest");
  expect(logicLines).not.toContain("LATEST");

  // Missing runtime dependencies stop with a clear error.
  expect(script).toContain('command -v "$1" >/dev/null 2>&1 || fail "$1 is required"');
  expect(script).toContain("require_command 'curl'");
  expect(script).toContain('fail "sha256sum or shasum is required"');
}

/**
 * Commands that would change something outside the temporary workspace. `rm`
 * is here too and exempted only for `cleanup`, whose whole job is removing
 * `$tmpdir` and `$install_tmp` — the one filesystem write a dry-run is allowed
 * to perform is undoing its own (issue #59).
 */
const DESTINATION_MUTATING_COMMANDS = ["mkdir", "cp", "mv", "chmod", "ln", "touch", "tar", "unzip"];

/**
 * Over-approximates the call graph: any mention of another top-level function's
 * name inside a body counts as an edge, whether it is a call, a `trap` handler,
 * or a word that merely looks like one. Over-approximating is the safe
 * direction for the unreachability assertions below — a function this reports
 * as reachable may not be, but one it reports as unreachable cannot be called.
 */
function reachableFrom(functions: Map<string, string>, roots: string[]): Set<string> {
  const names = new Set(functions.keys());
  const reached = new Set<string>();
  const pending = [...roots];

  while (pending.length > 0) {
    const name = pending.pop();
    if (name === undefined || reached.has(name)) {
      continue;
    }
    reached.add(name);
    for (const [word] of withoutComments(functions.get(name) ?? "").matchAll(/[A-Za-z_]\w*/g)) {
      if (names.has(word) && !reached.has(word)) {
        pending.push(word);
      }
    }
  }

  return reached;
}

/**
 * `--dry-run` must resolve and print a plan without downloading, extracting, or
 * placing anything (issue #59). The e2e suite proves that by running a real
 * `sh` and inspecting the workspace afterwards; this scan proves the weaker but
 * config-independent half — that the download, verification, extraction, and
 * placement steps are not reachable from the dry-run entry points at all, so no
 * config can produce an installer whose dry-run reaches one.
 */
function assertDryRunSideEffectFreedom(script: string): void {
  const functions = topLevelFunctions(script);
  const reachable = reachableFrom(functions, [
    "check_plan_dependencies",
    "resolve_install_plan",
    "validate_install_plan",
    "print_install_plan",
  ]);

  for (const name of [
    "execute_install_plan",
    "install_binary",
    "extract_archive",
    "list_archive_entries",
    "require_unique_archive_entry",
    "resolve_expected_checksum",
    "verify_sha256",
  ]) {
    expect([...functions.keys()]).toContain(name);
    expect([...reachable]).not.toContain(name);
  }

  for (const name of reachable) {
    for (const line of withoutComments(functions.get(name) ?? "").split("\n")) {
      // Quoted text is blanked first, so a command name appearing as an
      // argument — `require_command 'mkdir'` — is not read as an invocation.
      const shellSyntax = withoutQuotedText(line);
      const commands =
        name === "cleanup"
          ? DESTINATION_MUTATING_COMMANDS
          : [...DESTINATION_MUTATING_COMMANDS, "rm"];
      for (const command of commands) {
        if (new RegExp(String.raw`(?:^|[;&|(]|\|\||&&)\s*${command}\b`).test(shellSyntax)) {
          throw new Error(`Dry-run reachable ${name}() runs ${command}: ${line}`);
        }
      }
      // The checksum index is the only asset a dry-run may fetch: the archive
      // and the verification checksum file must stay untouched until an
      // install actually runs.
      if (/\bcurl_download\b/.test(shellSyntax) && !/\$checksum_index_url\b/.test(line)) {
        throw new Error(`Dry-run reachable ${name}() downloads a non-index asset: ${line}`);
      }
    }
  }
}

/** Drops whole-line shell comments so an assertion matches code, not prose. */
function withoutComments(script: string): string {
  return script
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
}

function assertChecksumVerification(script: string): void {
  // Lookup is exact string equality on the raw asset name — never a regex,
  // glob, or the URL-encoded path segment — and it counts every matching row
  // instead of stopping at the first, so a duplicated row cannot be resolved by
  // whichever one the file happens to list first (issue #44).
  // The checksum file is redirected in, never an operand: an operand of the
  // form identifier=value is a variable assignment to awk, so a $tmpdir-derived
  // path holding an "=" would leave awk reading standard input instead.
  expect(script).toContain(`awk -v name="$archive_asset_name" '
    $2 == name { matches = matches + 1; digest = $1 }
    END { print (matches + 0) " " digest }
  ' < "$checksum_path"`);
  expect(script).not.toContain('name="$archive_path_segment"');
  expect(script).not.toMatch(/grep[^\n]*checksum/);
  // An `exit` in the match action would restore the first-row-wins lookup while
  // leaving every other assertion here satisfied.
  expect(withoutComments(script)).not.toMatch(/\$2 == name[^\n]*\bexit\b/);

  // The count is what decides missing / unique / duplicate, and it decides
  // before the token reaches format validation: duplicated rows fail as
  // duplicates whether their checksums agree, differ, or are malformed.
  expect(script).toContain(
    `  [ "$checksum_matches" != "0" ] || fail "checksum entry not found for $archive_asset_name"
  [ "$checksum_matches" = "1" ] || fail "duplicate checksum entries for $archive_asset_name"`,
  );
  expect(script.indexOf('fail "duplicate checksum entries')).toBeLessThan(
    script.indexOf('fail "malformed checksum for'),
  );
  // A checksum file awk could not read is a host problem, not a Release with a
  // missing row; the two must not collapse back into one message.
  expect(script).toContain('fail "failed to scan the checksum file for $archive_asset_name"');

  // Both backends compute a digest for the runtime to compare itself. Handing
  // the comparison to `sha256sum -c` would report a read or compute failure
  // with a mismatch's exit status, which is the conflation issue #43 removed.
  // `--` included deliberately: $archive_path is $tmpdir-derived, so a relative
  // TMPDIR beginning with `-` would otherwise be read as an option.
  expect(script).toContain('actual_checksum=$(sha256sum -- "$archive_path")');
  expect(script).toContain('actual_checksum=$(shasum -a 256 -- "$archive_path")');
  // Comments are stripped first: the runtime explains why it rejects the `-c`
  // form, so matching the raw text would find that explanation, not a call.
  expect(withoutComments(script)).not.toContain("sha256sum -c");
  expect(script).toContain('fail "archive checksum mismatch"');

  // A malformed expected checksum is its own error class, and the rejected
  // value — Release content — never reaches the message (issue #43).
  expect(script).toContain(
    'fail "malformed checksum for $archive_asset_name: expected 64 hexadecimal characters"',
  );

  // Expected-checksum resolution sits between the two downloads, so a checksum
  // file that cannot verify anything fails before the archive is transferred.
  expect(script).toContain(
    `  curl_download "$checksum_url" "$checksum_path" "checksum file"
  resolve_expected_checksum
  curl_download "$archive_url" "$archive_path" "archive"
  verify_sha256`,
  );

  // Both backends compare against the same normalized value, so an uppercase
  // checksum file cannot be accepted by one and rejected by the other. The
  // result is re-validated rather than trusted from the pipeline's status,
  // which reports only tr's.
  expect(script).toContain(
    `  expected_checksum=$(printf '%s' "$expected_checksum" | tr 'ABCDEF' 'abcdef')
  is_valid_sha256_hex "$expected_checksum" \\
    || fail "failed to normalize the expected checksum for $archive_asset_name"`,
  );
}

function assertRemoteLocalSeparation(script: string): void {
  // Downloads land on fixed local names; the remote asset name never becomes
  // part of a local path.
  expect(script).toContain('archive_path="$tmpdir/archive"');
  expect(script).toContain('checksum_path="$tmpdir/checksums"');
  expect(script).not.toContain("$tmpdir/$archive_asset_name");
  expect(script).not.toMatch(/\$tmpdir[^\n]*\$archive_asset_name/);
  expect(script).not.toMatch(/\$archive_asset_name[^\n]*\$tmpdir/);

  // The remote asset name is never a bare command operand: every expansion
  // must sit inside a double-quoted region. The generated script does not
  // escape double quotes, so an odd quote count before the expansion means
  // it is quoted.
  for (const line of script.split("\n")) {
    let index = line.indexOf("$archive_asset_name");
    while (index !== -1) {
      const quotesBefore = (line.slice(0, index).match(/"/g) ?? []).length;
      if (quotesBefore % 2 !== 1) {
        throw new Error(`Unquoted $archive_asset_name expansion in generated line: ${line}`);
      }
      index = line.indexOf("$archive_asset_name", index + 1);
    }
  }
}

function assertArchiveEntryValidation(script: string): void {
  // The uniqueness verdict is reached before extraction, and from a name-only
  // listing: a verbose listing would make the check depend on `tar`/`unzip`
  // output columns that differ between platforms (issue #39).
  expect(script).toContain(`extract_archive() {
  require_unique_archive_entry
  mkdir -p "$extract_dir"`);
  expect(script).toContain('tar -tzf "$archive_path" > "$listing_path"');
  expect(script).toContain('unzip -Z1 "$archive_path" > "$listing_path"');
  expect(withoutComments(script)).not.toContain("tar -tvzf");

  // Whole-record equality on the listing, never a regex, glob, or substring —
  // the same exact-match rule checksum lookup uses. Both sides are concatenated
  // with "" so awk compares strings: a bare == between two numeric strings
  // compares numerically, which would make a numeric path match another
  // spelling of the same number.
  expect(script).toContain(`awk -v path="$BINARY_PATH_IN_ARCHIVE" '`);
  expect(script).toContain(`if (($0 "") == (path ""))`);
  expect(withoutComments(script)).not.toMatch(/^\s*(if \()?\$0 == path/m);
  expect(script).toContain(`fail "archive entry not found: $BINARY_PATH_IN_ARCHIVE"`);

  // An entry that differs from the configured path only in spelling counts
  // toward the total, because BSD tar would extract it for that path while GNU
  // tar would not. Only an exact name is installed, and only when it is alone.
  // Both the leading and the interior `.` component must be normalized: BSD tar
  // skips such a component anywhere in a stored name, not only at the front.
  expect(script).toContain(`while (name ~ /^\\.\\//) name = substr(name, 3)`);
  expect(script).toContain(`while (name ~ /\\/\\.\\//) gsub(/\\/\\.\\//, "/", name)`);
  expect(script).toContain(`gsub(/\\/\\/+/, "/", name)`);
  // A trailing "/." is the one spelling no e2e fixture can carry — a staged
  // file cannot be named "bin/demo/." on any filesystem — so this assertion is
  // the only thing standing between deleting the line and a silent regression.
  expect(script).toContain(`sub(/\\/\\.$/, "", name)`);
  expect(script).toContain('[ "$exact_entry_matches" = "1" ]');
  expect(script).toContain('[ "$total_entry_matches" = "1" ]');

  // The listing is materialized instead of piped into awk, so a listing command
  // that failed cannot be reported as a missing or unique entry.
  expect(script).toContain('listing_path="$tmpdir/listing"');
  expect(withoutComments(script)).not.toMatch(/tar -tzf[^\n]*\|/);
  expect(withoutComments(script)).not.toMatch(/unzip -Z1[^\n]*\|/);
}

function assertArchiveFormat(script: string, format: ArchiveFormat): void {
  expect(script).toContain(`ARCHIVE_FORMAT='${format}'`);

  // Both extraction paths are emitted behind the ARCHIVE_FORMAT dispatch,
  // with the format-specific dependency check.
  expect(script).toContain("tar.gz) require_command 'tar' ;;");
  expect(script).toContain("zip) require_command 'unzip' ;;");
  expect(script).toContain(
    'tar -xzf "$archive_path" -C "$extract_dir" -- "$BINARY_PATH_IN_ARCHIVE"',
  );
  expect(script).toContain('unzip -q "$archive_path" "$BINARY_PATH_IN_ARCHIVE" -d "$extract_dir"');
}

function assertVersionFlow(script: string, hasVersionPlaceholder: boolean): void {
  // Pinned installs always download from the encoded release tag path.
  expect(script).toContain(
    'archive_url="https://github.com/$owner_path/$repo_path/releases/download/$version_path/$archive_path_segment"',
  );

  // The VERSION asset concept is gone entirely (issue #111): no config or
  // template shape emits a version file fetch anymore.
  expect(script).not.toContain("read_version_file");
  expect(script).not.toContain("VERSION_FILE_NAME");

  if (hasVersionPlaceholder) {
    expect(script).toContain("resolve_expected_release_tag() {");
    expect(script).toContain("render_archive_asset_name_prefix() {");
    expect(script).toContain("render_archive_asset_name_suffix() {");
    expect(script).toContain(
      'checksum_index_url="https://github.com/$owner_path/$repo_path/releases/latest/download/$checksum_index_path_segment"',
    );
    expect(script).toContain(
      'resolved_version=$(resolve_expected_release_tag "$checksum_index_path" "$prefix" "$suffix")',
    );
    // The checksum-index scan and the final verification never merge into
    // one shared local path — they can legitimately come from two different
    // releases if the latest release changes mid-install.
    expect(script).toContain('checksum_index_path="$tmpdir/checksums_index"');
    return;
  }

  expect(script).not.toContain("resolve_expected_release_tag");
  expect(script).toContain(
    'archive_url="https://github.com/$owner_path/$repo_path/releases/latest/download/$archive_path_segment"',
  );
}
