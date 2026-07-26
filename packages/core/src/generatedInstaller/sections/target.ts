import { CANONICAL_ARCHITECTURES, UNAME_ARCHITECTURES } from "../../architectureLabels";
import type { TargetArch, TargetOS } from "../../installerConfig";
import { TARGET_OPERATING_SYSTEMS } from "../../installerConfigValidators";
import type { RenderContext } from "../renderContext";

/**
 * detect_target() outputs the canonical OS/architecture pair only. Asset-name
 * concerns — `archive.osCase` casing and `architectureLabels` resolution —
 * are applied later, in render_archive_asset_name() and
 * resolve_asset_arch_label(), so every consumer of detect_target sees the
 * canonical values.
 *
 * The three rejection paths fail for different reasons and therefore carry
 * different diagnostics (issue #54): an OS or architecture the runtime does not
 * recognize at all, versus a recognized pair the generated installer was not
 * configured to publish. Each case's accepted values and the list its
 * diagnostic prints come from the same definition, so the two cannot drift.
 * Raw `uname` output is kept alongside the canonical values because it is what
 * a bug report needs and canonicalization discards it.
 */
export function renderTarget({ config }: RenderContext): string {
  return `detect_target() {
  raw_os=$(uname -s)
  raw_arch=$(uname -m)
  os=$(printf '%s' "$raw_os" | tr '[:upper:]' '[:lower:]')
  arch=$raw_arch

  case "$os" in
${osCases()}
    *) fail "unsupported OS: $os" \\
      "detected uname: $raw_os $raw_arch" \\
      "supported operating systems: ${diagnosticList(TARGET_OPERATING_SYSTEMS)}" ;;
  esac

  case "$arch" in
${archCases()}
    *) fail "unsupported architecture: $arch" \\
      "detected uname: $raw_os $raw_arch" \\
      "supported architectures: ${diagnosticList(CANONICAL_ARCHITECTURES)}" \\
      "recognized uname -m values: ${diagnosticList(recognizedUnameArchitectures())}" ;;
  esac

  case "$os/$arch" in
${targetCases(config.targets)}
    *) fail "unsupported target: $os/$arch" \\
      "detected uname: $raw_os $raw_arch" \\
      "configured targets: ${diagnosticList(canonicalTargets(config.targets))}" ;;
  esac

  printf '%s %s\\n' "$os" "$arch"
}

`;
}

function osCases() {
  return TARGET_OPERATING_SYSTEMS.map((os) => `    ${os}) os=${os} ;;`).join("\n");
}

function archCases() {
  return CANONICAL_ARCHITECTURES.map(
    (arch) => `    ${UNAME_ARCHITECTURES[arch].join("|")}) arch=${arch} ;;`,
  ).join("\n");
}

function targetCases(targets: Array<{ os: TargetOS; arch: TargetArch }>) {
  return canonicalTargets(targets)
    .map((target) => `    ${target}) ;;`)
    .join("\n");
}

function canonicalTargets(targets: Array<{ os: TargetOS; arch: TargetArch }>) {
  return targets.map((target) => `${target.os}/${target.arch}`);
}

function recognizedUnameArchitectures() {
  return CANONICAL_ARCHITECTURES.flatMap((arch) => UNAME_ARCHITECTURES[arch]);
}

function diagnosticList(values: readonly string[]) {
  return values.join(", ");
}
