/**
 * The `--dry-run` half of the install flow (issue #59): reading the install
 * destination's current state, deciding what an install would do to it, and
 * printing the plan `resolve_install_plan` produced.
 *
 * Nothing here writes to the filesystem or to the network. Plan resolution
 * itself lives in installFlow.ts and is shared with the actual install, so the
 * plan a dry-run prints is the one the install would carry out rather than a
 * second description of it.
 */

/**
 * Classifies `$install_path` without touching it, following the existing
 * install target policy (issue #37): only an absent path or a regular file is
 * something an install may write over.
 *
 * The symlink test comes first because `[ -e ]` is false for a dangling link,
 * which would otherwise be reported as `absent` and planned as `create`. Every
 * later test therefore describes the path's own type only once it is known not
 * to be a link. `other` covers the types no test above matched — FIFO, socket,
 * device node — named as a class rather than probed individually, because the
 * policy treats all of them the same way.
 */
export function renderInspectDestination(): string {
  return `inspect_destination() {
  if [ -L "$install_path" ]; then
    destination_status=symlink
  elif [ ! -e "$install_path" ]; then
    destination_status=absent
  elif [ -d "$install_path" ]; then
    destination_status=directory
  elif [ -f "$install_path" ]; then
    destination_status=regular-file
  else
    destination_status=other
  fi

  case "$destination_status" in
    absent) planned_action=create ;;
    regular-file) planned_action=replace ;;
    *) planned_action=reject ;;
  esac
}

`;
}

/**
 * Reports a plan that names no executable install as a failure, so a caller
 * can act on `--dry-run`'s exit status instead of parsing the printed plan.
 * Every other pre-install check — version, target, architecture label, archive
 * filename, install directory, latest tag resolution — already fails inside
 * plan resolution, which leaves the destination policy as the one verdict
 * reachable only after a complete plan exists.
 *
 * Only `--dry-run` calls this. The actual install still overwrites whatever
 * stands at the destination: enforcing the policy there changes an install's
 * behavior, and that is issue #37's decision to make rather than this one's.
 */
export function renderValidateInstallPlan(): string {
  return `validate_install_plan() {
  [ "$planned_action" = reject ] || return 0
  fail "install target is not a regular file: $install_path" \\
    "destination status: $destination_status" \\
    "an install would have to replace it, which is refused"
}

`;
}

/**
 * Writes the plan to stdout, the one place a generated installer puts a result
 * the caller explicitly asked for (issue #49). Diagnostics produced while
 * resolving the plan — the requested URL, the resolved tag, a rejected
 * destination — go to stderr, so a caller may read this output on its own.
 *
 * The field order is fixed and every field is always printed, so the shape is
 * predictable without being a stable machine-readable API: this is
 * human-readable text, and issue #60 owns the machine-readable URL output.
 *
 * Release-controlled values do reach this text — the resolved tag and the
 * archive filename built from it — but `resolve_expected_release_tag` and
 * `validate_archive_asset_name` have already rejected both unless they are
 * free of whitespace and control characters, so no scrub is repeated here.
 */
export function renderPrintInstallPlan(): string {
  return `print_install_plan() {
  printf '%s\\n' "Install plan"
  printf '\\n'
  printf '%s\\n' "release source: $release_source"
  printf '%s\\n' "requested version: \${requested_version:-none}"
${renderResolvedVersionLine()}  printf '%s\\n' "target: $os/$arch"
  printf '%s\\n' "asset architecture label: $asset_arch_label"
  printf '%s\\n' "archive asset: $archive_asset_name"
  printf '%s\\n' "checksum index URL: \${checksum_index_url:-not used}"
  printf '%s\\n' "checksum URL: $checksum_url"
  printf '%s\\n' "archive URL: $archive_url"
  printf '%s\\n' "install path: $install_path"
  printf '%s\\n' "destination status: $destination_status"
  printf '%s\\n' "planned action: $planned_action"
  printf '%s\\n' "network access during dry-run: $network_access"
}

`;
}

/**
 * `$resolved_version` is empty for exactly one flow: a latest install whose
 * archive filename template has no `{version}`, which downloads from
 * `/releases/latest/download` without ever learning the release tag. That is a
 * property of the configured template rather than a resolution that failed — a
 * latest install that cannot resolve a tag it does need fails before reaching
 * here — so the field says so instead of reporting a missing version.
 */
function renderResolvedVersionLine(): string {
  return `  if [ -n "$resolved_version" ]; then
    printf '%s\\n' "resolved version: $resolved_version"
  else
    printf '%s\\n' "resolved version: not resolved by design"
  fi
`;
}
