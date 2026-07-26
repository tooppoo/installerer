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
 * configured to publish. Two rules keep those diagnostics honest.
 *
 * Recognized and configured are named separately. What the runtime recognizes is
 * wider than what an installer publishes — a Linux-only installer still
 * recognizes `darwin` — so every path also reports the configured targets, and
 * the runtime lists never claim to be what is "supported".
 *
 * Each list is rendered from the same definition as the `case` arms it
 * describes, so a value the runtime accepts cannot go missing from the list a
 * diagnostic advertises. Raw `uname` output is reported alongside the canonical
 * values because it is what a bug report needs and canonicalization discards it.
 */
export function renderTarget({ config }: RenderContext): string {
  const detectedUname = "detected uname: $raw_os $raw_arch";
  const configuredTargets = `configured targets: ${diagnosticList(canonicalTargets(config.targets))}`;

  const unsupportedOs = failCall("unsupported OS: $os", [
    detectedUname,
    `recognized operating systems: ${diagnosticList(TARGET_OPERATING_SYSTEMS)}`,
    configuredTargets,
  ]);
  const unsupportedArch = failCall("unsupported architecture: $arch", [
    detectedUname,
    `recognized architectures: ${diagnosticList(CANONICAL_ARCHITECTURES)}`,
    `recognized uname -m values: ${diagnosticList(recognizedUnameArchitectures())}`,
    configuredTargets,
  ]);
  const unsupportedTarget = failCall("unsupported target: $os/$arch", [
    detectedUname,
    configuredTargets,
  ]);

  return `detect_target() {
  raw_os=$(uname -s)
  raw_arch=$(uname -m)
  os=$(printf '%s' "$raw_os" | tr '[:upper:]' '[:lower:]')
  arch=$raw_arch

  case "$os" in
${osCases()}
    *) ${unsupportedOs} ;;
  esac

  case "$arch" in
${archCases()}
    *) ${unsupportedArch} ;;
  esac

  case "$os/$arch" in
${targetCases(config.targets)}
    *) ${unsupportedTarget} ;;
  esac

  printf '%s %s\\n' "$os" "$arch"
}

`;
}

/** Renders one `fail` call, continuing each diagnostic detail onto its own line inside the `case` arm. */
function failCall(headline: string, details: readonly string[]) {
  return [`fail "${headline}"`, ...details.map((detail) => `"${detail}"`)].join(" \\\n      ");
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
