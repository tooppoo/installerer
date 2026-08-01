import { renderCleanupTrap } from "./installTmpFile";

/**
 * Creates the temporary workspace, and installs the traps that clean up
 * $install_tmp and $tmpdir (see installTmpFile.ts) before it exists, so there
 * is no window in which tmpdir exists but a HUP/INT/TERM would leave it
 * uncleaned.
 *
 * Callable more than once per run and does nothing after the first call: a
 * `{version}` template's latest plan resolution needs the workspace for the
 * checksum-index fetch, and `execute_install_plan` needs it for the downloads,
 * but a pinned or versionless plan resolution needs no workspace at all. That
 * is what lets `--dry-run` leave those two flows without a temporary directory
 * rather than creating one it would only remove again (issue #59).
 *
 * `checksum_index_path` is only emitted when the caller actually performs a
 * checksum-index latest install ({version} archive templates, issue #111);
 * a versionless template never reads it, and ShellCheck (SC2034) flags an
 * unread assignment when nothing in the whole script happens to reference the
 * name elsewhere.
 */
export function renderSetupWorkspace(hasChecksumIndex = false): string {
  return `setup_workspace() {
  [ -z "\${tmpdir:-}" ] || return 0
${renderCleanupTrap()}  tmpdir=$(mktemp -d) || fail "failed to create temporary directory"
  archive_path="$tmpdir/archive"
  checksum_path="$tmpdir/checksums"
${hasChecksumIndex ? '  checksum_index_path="$tmpdir/checksums_index"\n' : ""}  listing_path="$tmpdir/listing"
  extract_dir="$tmpdir/extract"
}

`;
}
