# Generated Installer Runtime

`installerer` generates a single POSIX `sh` script named `install.sh`.

The generated script contains a small runtime that parses arguments, detects the host target, resolves GitHub Release asset URLs, downloads an archive and checksum file, verifies the archive checksum, extracts the configured binary entry, and places the binary in the install directory.

This document describes runtime mechanics: how arguments are parsed, how URLs are encoded, how checksum lookup is implemented, and how extraction and binary placement work. Latest/pinned install semantics (what a latest vs. pinned install actually resolves to, the network access boundary, reproducibility differences, and the guarantees and limits of checksum verification) are documented in [the install semantics document](./install-semantics.md). This document does not redefine that semantics; it references it where relevant.

## Arguments

The generated installer accepts:

```text
--version <version>
--install-dir <dir>
--dry-run
--requirements
--check-requirements
--help
```

Omitting `--version` installs the latest release; whether that resolves an actual release tag depends on whether `archive.nameTemplate` contains `{version}` (see [Version Resolution](#version-resolution)).

Passing `--version <version>` installs the pinned release tag. `--version latest` is rejected because latest installs are represented by omitting `--version`.

If `--install-dir` is omitted, the generated script uses `defaults.installDir` from JSON config. When config omits that field, the generator normalizes it to `$HOME/.local/bin`.

A resolved install directory containing a control character is refused, for every install and not only under `--dry-run`. The install path is a value the runtime prints, so a newline or a terminal escape sequence in it would forge output lines or reach the terminal — the same rule already applied to the release tag and the archive filename.

JSON config intentionally has no `defaults.version` field.

`--version`, `--install-dir`, and `--dry-run` are **install options**; `--requirements` and `--check-requirements` are **test options** — see [Runtime Requirements Introspection](#runtime-requirements-introspection) below for their behavior and the rule against mixing the two groups. `--dry-run` is a terminal modifier of the install flow rather than a separate mode: it resolves the same plan an install would, and stops before executing it (see [Dry Run And The Install Plan](#dry-run-and-the-install-plan)).

## Output Streams

The generated installer separates stdout from stderr by purpose, so a shell script or a CI job can consume its output without parsing prose.

**A normal install exposes an empty stdout.** On success and on failure alike, everything the install has to say goes to stderr: download progress, the resolved version, the install source, the completion message, warnings, and errors. A caller may therefore capture stdout and read anything that appears there as the result of a display or query option, never as install chatter.

**An explicit display or query option writes its result to stdout.** `--help` prints the usage text, `--requirements` prints the requirement list, `--check-requirements` prints the check result, and `--dry-run` prints the install plan. `--check-requirements` and `--dry-run` keep their result on stdout even when they exit non-zero — the exit status carries the verdict, and the result the caller asked for is not demoted to a diagnostic because of it.

**An option error writes nothing to stdout.** The whole diagnostic goes to stderr. An unknown option prints the usage text there before its error; an option given without its value reports the error alone, because the option itself was recognized.

Non-error messages go through a single `log` helper and errors through `fail`, so the two paths stay separately controllable rather than each call site deciding for itself:

```sh
log() {
  printf '%s\n' "$*" >&2
}
```

The temporary directory, the archive entry listing, and the extracted directory are not printed at all. Such a listing is unbounded output that no normal install needs, so it was removed rather than redirected.

See [the generated installer stdout/stderr contract ADR](../adr/20260728T143536Z_generated-installer-stdout-stderr-contract.md) for the rationale, the rejected alternatives, and what a future `--quiet` may and may not suppress. The [output stream scenarios](../../e2e/outputStreams.repor) run every rule above against real `sh`, writing down the whole of stderr for an install so that a reintroduced message is a failure rather than output an assertion happens not to look at.

### Internal Data Output

Shell functions whose stdout is their return value are outside this policy. `detect_target()`, `resolve_asset_arch_label()`, `render_archive_asset_name()`, and the other helpers the runtime invokes as `value=$(helper ...)` write their result to stdout, because that is how a POSIX shell function returns a string.

That stdout is consumed by the calling command substitution and never reaches the invoking process. A function that has both a value and a diagnostic to emit writes only the value to stdout and sends the diagnostic to stderr, so a diagnostic can never be captured as data.

## Install Flow

An install is resolved before it is performed. The runtime separates the two into four steps:

```text
resolve_install_plan   # release source, release tag, target, asset name, URLs, destination state
print_install_plan     # the plan, to stdout                        (--dry-run only)
validate_install_plan  # the install destination policy verdict     (--dry-run only)
execute_install_plan   # download, verify, extract, place
```

`main` always runs `resolve_install_plan`. Under `--dry-run` it then prints the plan, validates it, and exits; otherwise it runs `execute_install_plan` and never validates. Printing comes before validating so that a rejected plan is still on stdout when the process exits non-zero, per [the output stream rules](#output-streams).

`resolve_install_plan` decides everything an install is determined by and performs none of it. Whether the release comes from `--version` or from the latest release is a branch inside it, not a separate function — so a latest install and a pinned install share the target detection, the archive filename rendering, the URL construction, and the destination inspection rather than each implementing them.

That sharing is what [Dry Run And The Install Plan](#dry-run-and-the-install-plan) below rests on: `--dry-run` stops after the first three steps, and the plan it prints is the plan an install would carry out. `validate_install_plan` is the one step the two do not share, and [Validation And Exit Status](#validation-and-exit-status) explains why.

## Target Detection And Architecture Label Resolution

`resolve_install_plan` calls `detect_target()` first, then resolves the asset architecture label before rendering the archive asset name. This is two distinct stages, not one (issue #76):

```text
raw runtime OS/architecture (uname -s / uname -m)
  -> canonical_os, canonical_arch
  -> asset_arch_label
  -> archive asset name
```

**Stage 1 — runtime canonicalization.** `detect_target()` reads `uname -s`/`uname -m`, keeps both raw values for diagnostics, and resolves them to a canonical OS/architecture pair. The initial architecture mapping only recognizes real `uname -m` outputs:

```sh
case "$arch" in
  x86_64) arch=x86_64 ;;
  aarch64|arm64) arch=aarch64 ;;
  *) fail "unsupported architecture: $arch" \
    "detected uname: $raw_os $raw_arch" \
    "recognized architectures: x86_64, aarch64" \
    "recognized uname -m values: x86_64, aarch64, arm64" \
    "configured targets: linux/x86_64" ;;
esac
```

`arm64` (as reported by some `uname -m` builds) canonicalizes to `aarch64`. `amd64` is not accepted here — it is a Release-asset-label spelling, not a `uname -m` output, and is out of scope for this initial mapping. Any other value fails immediately with `unsupported architecture: <value>`, before the configured `os/arch` target list is even consulted. `detect_target()` then checks the canonical `os/arch` pair against the configured `targets` and fails with `unsupported target: <os>/<arch>` if the pair was not selected. `detect_target()` always outputs the canonical lowercase pair; asset-name spelling concerns (`archive.osCase` casing, `architectureLabels`) are applied downstream by `render_archive_asset_name()` and `resolve_asset_arch_label()`.

### Unsupported Target Diagnostics

Stage 1 can fail for three different reasons, each needing different evidence, so each prints its own detail lines below the headline (issue #54). All three report the raw `uname -s`/`uname -m` pair — the input a bug report needs, and the input canonicalization discards — plus the `os/arch` pairs this installer was generated for, and all three are printed before any network access:

- `unsupported OS: <canonical os>` — plus the operating systems the runtime recognizes.
- `unsupported architecture: <raw uname -m>` — plus the canonical architectures the runtime recognizes, and every `uname -m` spelling accepted for them.
- `unsupported target: <canonical os>/<canonical arch>` — the configured targets are the whole answer here, so no runtime list is repeated.

What the runtime recognizes and what an installer publishes are reported as separate lists, because they are different sets: the runtime of a Linux-only installer still recognizes `darwin`. A host the runtime cannot recognize at all therefore reports both:

```text
installerer: unsupported architecture: riscv64
 detected uname: Linux riscv64
 recognized architectures: x86_64, aarch64
 recognized uname -m values: x86_64, aarch64, arm64
 configured targets: linux/x86_64, linux/aarch64
```

A host the runtime does recognize, but which this installer publishes no assets for, has nothing to say about recognition:

```text
installerer: unsupported target: darwin/aarch64
 detected uname: Darwin arm64
 configured targets: linux/x86_64, linux/aarch64
```

Each list is rendered from the same definition as the `case` arms it describes, so a value the runtime accepts cannot go missing from the list a diagnostic advertises. The lists name canonical values only: `configured targets` reports `targets` as configured, never the `asset_arch_label` those targets publish under, so a project publishing `linux/x86_64` as `amd64` still reads `linux/x86_64` here.

**Stage 2 — architecture label resolution.** `resolve_asset_arch_label()` maps the canonical OS/architecture pair to the `asset_arch_label` embedded in Release asset names, using a `case` statement generated from `architectureLabels`. The mapping is per OS, so the same canonical architecture may publish under a different label on each OS:

```sh
resolve_asset_arch_label() {
  canonical_os=$1
  canonical_arch=$2

  case "$canonical_os/$canonical_arch" in
    linux/x86_64) asset_arch_label='x86_64' ;;
    linux/aarch64) asset_arch_label='aarch64' ;;
    darwin/x86_64) asset_arch_label='x86_64' ;;
    darwin/aarch64) asset_arch_label='aarch64' ;;
    *) fail "unsupported target: $canonical_os/$canonical_arch" ;;
  esac

  printf '%s\n' "$asset_arch_label"
}
```

The case values shown above are the default mapping — each canonical architecture maps to itself on every OS, the OS-reported name, not a build-tool convention such as Go's GOARCH (`amd64`/`arm64`). A custom `architectureLabels` config (flat, applied to every OS, or per OS — see [the archive format contract](./installer-contract.md#archive-format-contract)) changes only the right-hand side of each case arm, never the left-hand `canonical_os`/`canonical_arch` values or the runtime canonicalization in stage 1. `{arch}` and `{target}` in `archive.nameTemplate` expand to `asset_arch_label`, not to `canonical_arch` — so the same binary target can be published under any configured asset name spelling (`x86_64`, `amd64`, or a custom label such as `x64`) without changing how the generated installer detects the host. Multiple targets may resolve to the same `asset_arch_label` (for example both architectures mapped to `universal`); this is allowed and is treated as a distribution/naming choice, not a validation error.

`asset_arch_label` values are validated at generation time against `^[A-Za-z0-9._+-]+$`, with `.` and `..` rejected explicitly even though they match that pattern (see [the archive template validation design](../design/archive-template-validation.md)). After expansion, the full archive asset filename is re-validated the same way as any other archive filename.

## Version Resolution

`main` sets the release source from the presence of `--version`:

- omitted → `latest`
- `--version <version>` → `pinned`
- `--version latest` → rejected, matching the exact lowercase string `latest` only

A pinned release source validates the version as a Git tag name inside the runtime, using a helper that mirrors checking `refs/tags/<version>` as a Git refname. The generated script does not depend on the `git` command. Empty values, `latest`, whitespace, control characters, and other refname-invalid values are rejected as unsafe version strings.

What a latest release source resolves for each template shape — the checksum-index scan for a `{version}` template, and the direct `latest/download` fetches for a versionless template — is defined in [the latest install semantics](./install-semantics.md#latest-install-semantics). The notes below cover only the runtime implementation of that semantics:

- The checksum-index scan reads the index's filename column as an exact whitespace-delimited field, using the same field parsing as checksum lookup.
- The resolved version is logged before the tag-specific download. A versionless template's latest install logs the install source as `latest` and logs no resolved version.
- A pinned release source never performs the checksum-index scan.
- The release tag version is used two ways, which are kept distinct: it is percent-encoded as a URL path segment for the GitHub Release URL, and it is expanded raw (not URL-encoded) into the `{version}` placeholder of the archive filename template. The expanded archive filename is then re-validated, so a Git-tag-valid version producing an unsafe archive filename (for example a tag containing `/`) is rejected.

A pinned install behaves the same regardless of `{version}` presence: the `--version` value is validated as a Git tag name, percent-encoded as a URL path segment, and used in the `/releases/download/<encoded version>/<asset>` URL.

## Dry Run And The Install Plan

`--dry-run` resolves the install plan, prints it to stdout, and exits without installing anything. It combines with `--version` and `--install-dir`, and is refused together with `--requirements` / `--check-requirements`.

The plan it prints is the plan an install would carry out, because both run the same `resolve_install_plan` (see [Install Flow](#install-flow) above). Its fields are:

```text
Install plan

release source: latest | pinned
requested version: <version> | none
resolved version: <version> | not resolved by design
target: <canonical-os>/<canonical-arch>
asset architecture label: <label>
archive asset: <asset-name>
checksum index URL: <url> | not used
checksum URL: <url>
archive URL: <url>
install path: <resolved-path>
destination status: absent | regular-file | symlink | directory | other
planned action: create | replace | reject
network access during dry-run: none | checksum-index-only
```

The field order is deterministic and every field is always printed, but the output is human-readable text, not a stable machine-readable API — it may change without a deprecation cycle. [Issue #60](https://github.com/tooppoo/installerer/issues/60) owns machine-readable URL output.

`resolved version: not resolved by design` means the configured `archive.nameTemplate` has no `{version}`, so a latest install downloads from `latest/download` without ever learning the release tag. It is a statement about the template, not about a lookup that failed: a latest install that does need a tag and cannot resolve one fails instead of printing a plan.

### Network Access

A dry-run performs the same remote reads its release source and template shape require of plan resolution, and no others. The three cases follow directly from [the network access boundary](./install-semantics.md#network-access-boundary):

- **Pinned** — no request. The tag came from `--version`, so every URL is built from config and arguments.
- **Versionless template, latest** — no request. The URLs are `latest/download` URLs and no tag is involved.
- **`{version}` template, latest** — the checksum index is fetched, and only the checksum index. The tag-specific archive and checksum URLs are built from the resolved tag and are not requested.

### Side Effects

A dry-run does not create or modify the install directory, does not create, overwrite, or delete the install target, downloads no archive or verification checksum file, verifies no checksum, extracts nothing, copies or moves no binary, and runs no post-install processing.

The `{version}` template's latest dry-run creates a temporary directory for the checksum-index fetch. It is removed on normal and abnormal exit alike, by the same `cleanup` trap an install uses.

### Runtime Dependencies

A dry-run checks only the commands it will actually run. Each dependency declares the earliest stage that invokes it, and `--dry-run` gates on the stages plan resolution reaches — so a missing `tar`, `unzip`, `sha256sum`, `cp`, `mv`, `chmod`, or `mkdir` does not stop it. A `{version}` template's latest dry-run additionally requires the commands the checksum-index fetch and scan need.

### Validation And Exit Status

A dry-run runs every pre-install check that does not require performing the install: option combinations, version validation, target detection, architecture label resolution, archive asset name validation, install directory resolution, latest version resolution, and the existing install target policy.

`0` means every check above passed and a complete plan was resolved. A non-zero status means one of them rejected the install, or a latest release tag could not be resolved. A rejected destination is the one case where the plan is still printed before the failure: the exit status carries the verdict, and the result the caller asked for stays on stdout.

`destination status` and `planned action` follow the existing install target policy: an absent path is a `create`, a regular file is a `replace`, and a symlink, directory, or any other type is a `reject`. The symlink test runs before the existence test, so a dangling symlink is reported as a symlink rather than as an absent path. The actual install does not yet apply that policy — it still replaces a symlink or other non-regular destination — so a `reject` is currently a dry-run verdict about what _should_ happen, not a prediction of what the install would do. A directory destination is the exception: the install refuses that outright, because `mv` would move the binary into the directory rather than over it.

Three limits are worth stating plainly:

- The destination is observed, not held. Nothing stops it from changing between the dry-run and the install, and no latest release is reserved either. A successful dry-run therefore does not guarantee a successful install — it reports what the install would do given the state at the moment it ran.
- The destination's state is read with file tests, which fail closed. A path the runtime cannot stat — for example one under a directory that denies search — is reported as `absent` / `create`, and an existing file the runtime cannot write as `regular-file` / `replace`.
- Nothing here proves the install directory is writable. That stays a runtime premise, listed under `--check-requirements`'s `Not checked:` section rather than probed.

See [the dry run ADR](../adr/20260729T184908Z_dry-run-install-plan.md) for why plan resolution is shared, why a rejected destination fails only under `--dry-run` while the install still overwrites, and what was rejected along the way. The [dry-run scenarios](../../e2e/dryRun.repor) run every rule above against real `sh`.

## Runtime Dependencies

The generated script is POSIX `sh`, but it intentionally depends on external commands for practical and safer runtime behavior.

See [the runtime dependencies reference](../reference/runtime-dependencies.md) for the generated, authoritative list of required commands — it is derived from `packages/core/src/runtimeDependencies/definitions.ts` (issue #75), the single source of truth also used by the Web UI and by the generated installer's own `--requirements` / `--check-requirements` (below).

`curl` has no fallback in the MVP. If any required command is missing, the generated script stops with a clear error.

Each dependency also declares the earliest stage of a run that invokes it, which is what lets `--dry-run` gate on a subset instead of the whole list — see [its runtime dependencies](#runtime-dependencies-1).

## Runtime Requirements Introspection

Every generated installer accepts two additional, mutually exclusive-with-install options:

```text
--requirements
--check-requirements
```

`--requirements` prints the runtime requirements resolved for this specific config — the same underlying typed dependency definitions as [the runtime dependencies reference](../reference/runtime-dependencies.md) (`packages/core/src/runtimeDependencies/definitions.ts`), but resolved to this config's single archive-format command and annotated with per-dependency reasons, the POSIX `sh` premise, and the network/filesystem items — and exits `0`. It does not perform target detection, install-dir resolution, dependency checks, network access, or filesystem writes.

`--check-requirements` probes every checkable dependency with `command -v` and reports `ok:`/`missing:` for each, without stopping at the first missing command — it aggregates and reports all of them, then exits `0` if every checkable dependency is present or non-zero otherwise. Non-checkable items (network access, filesystem write permission) are listed under a trailing `Not checked:` section instead of being probed. POSIX `sh` itself is listed as a `Runtime premise:`, not as a checkable command.

Both options are terminal: they run before any install-flow work and never resolve an install plan. They classify as **test options**, distinct from the **install options** `--version` / `--install-dir` / `--dry-run`; combining a test option with an install option (e.g. `--version v1.0.0 --requirements`) is rejected. `--requirements --check-requirements` together is allowed and runs both, in that order, with the exit code following `--check-requirements`.

## URL Generation And Encoding

Generated installers download only from GitHub Release asset URLs for the configured repository.

The runtime percent-encodes URL path segments separately. It does not encode a complete URL as one string.

The encoded path segments are:

- owner
- repo
- release tag version
- archive asset filename
- checksum filename

Encoding is byte-wise over the UTF-8 bytes emitted by the shell environment. Space is encoded as `%20`, `/` as `%2F`, and non-ASCII text as percent-encoded UTF-8 bytes.

## Remote Asset Names And Local Paths

Remote asset names are kept separate from local temporary paths.

The archive asset name is used for checksum lookup and URL path generation. It is not appended to the temporary directory as a local filename.

The generated runtime uses fixed local paths:

```sh
archive_path="$tmpdir/archive"
checksum_path="$tmpdir/checksums"
extract_dir="$tmpdir/extract"
```

## Checksum Verification

The MVP supports only SHA-256.

The checksum file is expected to contain a digest and filename field. Lookup uses exact field equality:

```sh
awk -v name="$archive_asset_name" '
  $2 == name { matches = matches + 1; digest = $1 }
  END { print (matches + 0) " " digest }
' < "$checksum_path"
```

The archive asset filename is not treated as a regular expression, glob, or shell pattern.

The lookup requires exactly one row. It reads the whole checksum file and counts every row whose filename field equals the archive asset name, rather than stopping at the first one, so two rows for the same asset are a hard error instead of a value chosen by row order. Rows for any other asset are not counted, so a Release may publish as many of them as it likes, including duplicates of its own.

That count settles before the digest is inspected, which is what makes duplicate rows report the checksum file's own inconsistency rather than whichever row was reached first: rows that duplicate an asset fail as duplicates whether their digests agree, differ, or are malformed. The installer does not adopt the digest of any of them.

The digest of the single matching row is checked for shape before the archive is downloaded. It is accepted only when it is exactly 64 characters long and every character is one of `0-9`, `a-f`, or `A-F`. The check uses an explicit character list rather than a named character class or a range, so the accepted set does not shift with the host locale. An accepted digest is then normalized to lowercase.

If `sha256sum` exists, the script uses it; otherwise, if `shasum` exists, it runs `shasum -a 256`. Either way the command only computes the archive's digest, and the runtime compares that digest against the normalized value itself, so a checksum file is accepted or rejected identically whichever command the host provides. The comparison is not delegated to `sha256sum -c`, which reports a read or compute failure with the same nonzero status as a real mismatch.

Every checksum failure is a hard error, and each cause is reported as itself rather than collapsing into a mismatch:

- No row for the archive asset filename: `checksum entry not found for <asset>`.
- Two or more rows for the archive asset filename: `duplicate checksum entries for <asset>`. Neither the duplicated digests nor the offending rows are echoed back; the message names the asset only. The install stops before the archive is downloaded.
- A scan that does not complete, because the checksum file could not be read or the count could not be produced: `failed to scan the checksum file for <asset>`. A file the host could not read is a different problem from a Release that omitted the row, so it is never reported as a missing entry.
- A digest field that is not 64 hexadecimal characters: `malformed checksum for <asset>`. The install stops before the archive is downloaded, and the rejected value — release content the installer does not trust — is not echoed back; the message names the asset and the expected shape only.
- A normalization step that fails on an otherwise well-formed digest: `failed to normalize the expected checksum for <asset>`. Reporting this separately keeps a validated digest from being silently replaced by an empty one.
- A checksum command that cannot compute the archive's digest: `failed to compute archive checksum`. An unavailable or broken checksum command is a different problem from a bad download, so it is never reported as one.
- A well-formed digest that the downloaded archive does not match: `archive checksum mismatch`.

## Archive Extraction Policy

`binary.pathInArchive` is treated as an archive-relative file path. The runtime rejects empty paths, absolute paths, directory paths, backslash paths, `.` or `..` path segments, and any path whose whole value begins with `-`. This validation runs before `tar`/`unzip` is invoked and reaches the same conclusion as the config-time check, so an unsafe path is rejected consistently at both stages.

The runtime extracts only the configured binary entry.

### Entry Uniqueness

Before anything is extracted, the runtime reads a name-only listing of the archive (`tar -tzf`, or `unzip -Z1` zipinfo mode) and counts two things: the entries stored under exactly `binary.pathInArchive`, and the entries an extraction would accept for that path, which also covers names that only spell it differently. The install continues only when there is exactly one matching entry and it is stored under the exact path:

- A listing that cannot be produced stops the install with `failed to list <format> archive entries`. A corrupt or unreadable archive is never extracted on the assumption that its entries are fine.
- No matching entry stops the install with `archive entry not found: <path>`. Reporting this from the listing keeps a missing entry distinct from an extraction that failed for any other reason.
- Two or more matching entries stops the install with `archive contains <count> entries matching <path>`. Which entry an extraction yields depends on entry order and on the extracting tool, so the ambiguity is rejected rather than resolved by whichever entry happens to be written last. `unzip` does not even resolve it silently: it stops to ask whether to replace the first extraction, reading the answer from the installer's own standard input.
- A single match that is not stored under the exact path stops the install with `archive stores <path> under an equivalent path spelling`. BSD `tar` extracts a member stored as `bin/./demo` for the operand `bin/demo` while GNU `tar` does not, so counting both spellings is what keeps one archive from installing on one platform and failing on the other.

Which names count as the same path follows the rule BSD `tar` implements: a `.` component anywhere in the stored name is skipped, and redundant slashes are collapsed. So `./bin/demo`, `bin/./demo`, and `bin//demo` all count toward the total for `bin/demo`, and an archive holding any of them alongside the exact name is ambiguous. A leading `/`, a `..` component, and a differently-cased name are deliberately not treated as the same path: no `tar` or `unzip` matches those for the configured path, and folding case would reject an archive holding two legitimately distinct names.

Beyond that rule the count compares whole names, so a name that merely extends, ends with, or nests under the configured path is not a match, and neither is a glob or regular expression that would match it. Comparison is textual even when the path and the entry names are all digits, which a bare `awk` equality would compare numerically. Entries that do not match the configured path are not inspected at all — an archive may hold any number of other entries of any type.

The listing is written to `$tmpdir/listing` and read from there rather than piped into the scan, for the same reason [checksum verification](#checksum-verification) avoids a pipeline: a pipeline reports only the last command's exit status, so a listing command that died partway through would be reported as a missing or unique entry instead of as itself.

### Extraction

For `tar.gz`:

```sh
tar -xzf "$archive_path" -C "$extract_dir" -- "$BINARY_PATH_IN_ARCHIVE"
```

For `zip`:

```sh
unzip -q "$archive_path" "$BINARY_PATH_IN_ARCHIVE" -d "$extract_dir"
```

The whole-value leading-hyphen rule keeps the extracted path from being read as a `tar`/`unzip` option. The `zip` command passes the member name without a `--` separator, so a value such as `-x` or `-d` would otherwise be parsed as an option rather than an archive member, breaking the extract-only-the-configured-entry policy. A hyphen inside a later segment, such as `bin/-binary`, is allowed because the argument as a whole still does not begin with `-`.

### Entry Type

The extracted result's type is read back from the filesystem, not from the archive listing, because the extracted object is what the install copies:

```sh
[ ! -L "$extracted_binary" ]
[ -f "$extracted_binary" ]
```

The symlink test comes first so a link is reported as a link rather than as whatever it points at. A link to a regular file would otherwise pass the second test and install that file's content from outside the extraction directory. Every other non-regular type — FIFO, socket, device node — fails the regular-file test and is rejected as `archive binary entry is not a regular file`.

A hard link is not rejected as a type. `tar` stores the first member of a hard-linked set as an ordinary file and the rest as links to it, so extracting the stored-as-ordinary member produces a regular file and the install proceeds. Extracting a member stored as a link to a member the runtime did not extract fails as an extraction failure, because `tar` cannot create the link without its target.

### Platform Parity

Both checks are deliberately independent of how the host's `tar` and `unzip` differ:

- Uniqueness is decided from a name-only listing and whole-name equality, not from listing columns. Where the tools' own member matching differs, the wider set is counted, so the stricter verdict applies everywhere.
- Entry type is decided from the extracted object, not from mode or type fields the two tool families format differently.

One difference is not fully levelled: an entry name containing a newline is escaped by a GNU `tar` listing and printed raw by BSD `tar` and `unzip`, which splits one entry across two records. That can only add records, so such an archive may be rejected as ambiguous or fail later during extraction; it cannot hide a second entry or install one.

The [archive entry validation scenarios](../../e2e/archiveEntryValidation.repor) run these cases against real `sh`, `tar`, and `unzip` on both Linux and macOS CI, so the identical contract is proven on each rather than assumed from the implementation being platform-neutral.

## Binary Placement

The runtime places the binary as `binary.name` inside the selected install directory.

Placement uses a temporary file in the install directory, created with `mktemp` so its name is unpredictable rather than derived from `$$`:

```sh
install_tmp=$(mktemp -- "$INSTALL_DIR/.$BINARY_NAME.tmp.XXXXXX")
cp -- "$extracted_binary" "$install_tmp"
chmod -- 755 "$install_tmp"
mv -- "$install_tmp" "$INSTALL_DIR/$BINARY_NAME"
```

This avoids directly overwriting the destination before the copy and permission setup have succeeded.

The installed binary's mode is always `0755`, set explicitly rather than derived from `+x`, the extracted archive entry's stored mode, or `cp`'s mode-preservation behavior. `mktemp` creates `install_tmp` with mode `0600`; `chmod -- 755` then fixes the mode to an exact value, so the final mode never depends on the invoking shell's `umask`, the platform's `cp` implementation, or excess permission bits (setuid/setgid/sticky, group/world-write) an archive entry might carry. See [the installed binary permission mode ADR](../adr/20260710T175612Z_installed-binary-permission-mode.md) for the rationale.

## Non-Goals

The generated runtime does not:

- call the GitHub API
- access non-GitHub-Release URLs
- perform cosign verification
- verify SBOMs
- install shell completions
- integrate with package managers
- generate a Windows-native installer
