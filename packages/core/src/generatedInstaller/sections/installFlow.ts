import { templateUsesPlaceholder, type ArchiveTemplateSegment } from "../../archiveTemplate";
import type { RenderContext } from "../renderContext";
import { renderInstallCompletionMessage } from "./postInstall";
import {
  renderAssetPathSegments,
  renderChecksumIndexUrl,
  renderLatestReleaseUrls,
  renderOwnerRepoPathEncoding,
  renderVersionedReleaseUrls,
} from "./urlConstruction";

/**
 * Resolves everything an install is determined by, and nothing an install
 * does: the release source, the release tag, the detected target and its asset
 * architecture label, the archive filename, the two release URLs, and the
 * install destination's current state.
 *
 * `--dry-run` and an actual install both run exactly this function (issue
 * #59), so the plan a dry-run prints cannot drift from the plan an install
 * follows. Nothing here writes to the destination; the one side effect it may
 * have is the temporary workspace a `{version}` template's latest resolution
 * needs for its checksum-index fetch, which `cleanup` removes on any exit.
 *
 * `requested_version` is read from `$1` before `set -- $target` overwrites the
 * positional parameters. Every other value is left in a global for
 * `print_install_plan` and `execute_install_plan` to read, which is how a
 * POSIX shell function returns more than one string.
 */
export function renderResolveInstallPlan(context: RenderContext): string {
  return `resolve_install_plan() {
  requested_version=$1
  install_path="$INSTALL_DIR/$BINARY_NAME"

  if [ "$release_source" = pinned ]; then
    is_valid_git_tag "$requested_version" || fail "--version must be a valid Git tag and must not be latest"
  fi

  target=$(detect_target) || exit 1
  set -- $target
  os=$1
  arch=$2
  asset_arch_label=$(resolve_asset_arch_label "$os" "$arch") || exit 1

${renderOwnerRepoPathEncoding()}  checksum_index_url=
  network_access=none
${renderReleaseTagResolution(context.templateSegments)}
  archive_asset_name=$(render_archive_asset_name "$resolved_version" "$os" "$asset_arch_label")
  validate_archive_asset_name "$archive_asset_name"

${renderReleaseUrls(context.templateSegments)}
  inspect_destination
}

`;
}

/**
 * With `{version}`: the archive filename (and so the release tag) is not known
 * yet, so the workspace is set up first, the checksum file is fetched from the
 * latest release as a version-resolution index, and the extracted tag becomes
 * the resolved version (issue #111). This is the only remote read plan
 * resolution ever performs, and the only reason a dry-run may create a
 * temporary directory.
 *
 * Without `{version}`: a latest install downloads from
 * `/releases/latest/download` directly, so there is no tag to resolve and
 * `resolved_version` stays empty — the state `print_install_plan` reports as
 * `not resolved by design` and `renderReleaseUrls` selects the versionless
 * URLs on.
 *
 * A pinned install resolves to its requested tag under either template shape,
 * which is why the branch is on `$release_source` rather than on which of the
 * two functions the caller reached.
 */
function renderReleaseTagResolution(templateSegments: ArchiveTemplateSegment[]): string {
  const pinnedBranch = `  if [ "$release_source" = pinned ]; then
    resolved_version=$requested_version
  else
`;

  if (templateUsesPlaceholder(templateSegments, "version")) {
    return `${pinnedBranch}    setup_workspace
${indent(renderChecksumIndexUrl())}    network_access=checksum-index-only
    curl_download "$checksum_index_url" "$checksum_index_path" "checksum index"
    prefix=$(render_archive_asset_name_prefix "$os" "$asset_arch_label")
    suffix=$(render_archive_asset_name_suffix "$os" "$asset_arch_label")
    resolved_version=$(resolve_expected_release_tag "$checksum_index_path" "$prefix" "$suffix") || exit 1
    log "installerer: resolved latest version $resolved_version"
  fi
`;
  }

  return `${pinnedBranch}    resolved_version=
    log "installerer: install source latest"
  fi
`;
}

/**
 * A resolved tag always downloads from that tag's own release, whether it came
 * from `--version` or from the checksum index. Only a versionless template's
 * latest install has no tag, and it is the sole reason the `latest/download`
 * form is emitted at all — a `{version}` template can never reach it, so that
 * branch is left out of those installers rather than shipped as unreachable
 * shell.
 */
function renderReleaseUrls(templateSegments: ArchiveTemplateSegment[]): string {
  if (templateUsesPlaceholder(templateSegments, "version")) {
    return `${renderAssetPathSegments()}${renderVersionedReleaseUrls("resolved_version")}`;
  }

  return `${renderAssetPathSegments()}  if [ -n "$resolved_version" ]; then
${indent(renderVersionedReleaseUrls("resolved_version"))}  else
${indent(renderLatestReleaseUrls())}  fi
`;
}

/**
 * Carries out the resolved plan. Assumes `resolve_install_plan` has run, so
 * every value it reads is already validated.
 *
 * The step order is load-bearing: `resolve_expected_checksum` runs between the
 * two downloads so an unusable checksum file fails without transferring the
 * archive (issue #43).
 */
export function renderExecuteInstallPlan(): string {
  return `execute_install_plan() {
  setup_workspace
  curl_download "$checksum_url" "$checksum_path" "checksum file"
  resolve_expected_checksum
  curl_download "$archive_url" "$archive_path" "archive"
  verify_sha256
  extract_archive
  install_binary
${renderInstallCompletionMessage()}}

`;
}

/** Shifts a rendered fragment one level deeper, leaving blank lines empty. */
function indent(fragment: string): string {
  return fragment
    .split("\n")
    .map((line) => (line.length === 0 ? line : `  ${line}`))
    .join("\n");
}
