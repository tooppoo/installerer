import { templateUsesPlaceholder } from "../../archiveTemplate";
import type { RenderContext } from "../renderContext";
import {
  ARCHIVE_FORMAT_COMMAND_NAMES,
  ARCHIVE_FORMAT_DEPENDENCIES,
  CHECKSUM_DEPENDENCY,
} from "../../runtimeDependencies/definitions";
import type {
  RuntimeDependencyDefinition,
  RuntimeDependencyStage,
} from "../../runtimeDependencies/model";
import { renderCheckCondition } from "./requirementChecks";
import { shellLiteral } from "../shell";

function commandNameOf(dependency: RuntimeDependencyDefinition): string {
  if (dependency.check.type !== "command") {
    throw new Error(`expected a single-command dependency: ${dependency.id}`);
  }
  return dependency.check.command;
}

/**
 * ids of the per-archive-format dependencies (e.g. `tar`, `unzip`). Excluded
 * from the plain `require_command` list below because the `case
 * "$ARCHIVE_FORMAT"` block requires *both* archive-format commands
 * unconditionally (see test/helpers/staticAssertions.ts) — a resolved
 * dependency list only ever contains the one matching the config's format,
 * so the non-selected arm cannot come from `resolvedDependencies` itself.
 */
const ARCHIVE_DEPENDENCY_IDS = new Set(
  Object.values(ARCHIVE_FORMAT_DEPENDENCIES).map((dependency) => dependency.id),
);

/**
 * One fail-fast gate line per dependency, dispatching on `check.type` through
 * the same condition builder `--check-requirements` uses. A plain command gets
 * `require_command`, whose message names the command itself; anything else
 * falls back to the generic condition, so an "any-command"/"all-commands"
 * dependency added later can never be silently skipped the way a
 * hand-enumerated check-type list would.
 */
function renderGateLine(dependency: RuntimeDependencyDefinition): string {
  if (dependency.check.type === "command") {
    return `  require_command ${shellLiteral(commandNameOf(dependency))}`;
  }
  const condition = renderCheckCondition(dependency.check);
  return `  ${condition} || fail ${shellLiteral(`${dependency.label} is required`)}`;
}

/**
 * Generates the pre-install dependency gate from the same resolved
 * dependency list `--requirements` / `--check-requirements` use (issue #75),
 * so command names and the checksum alternative are never hand-duplicated.
 *
 * `check_plan_dependencies` is the `--dry-run` counterpart (issue #59): it
 * gates on the declared stage of each dependency rather than on the whole
 * list, so a host that could not complete an install can still be shown the
 * plan that install would follow.
 */
export function renderDependencies(context: RenderContext): string {
  const { config, resolvedDependencies } = context;
  const otherDependencies = resolvedDependencies.dependencies.filter(
    (dependency) =>
      !ARCHIVE_DEPENDENCY_IDS.has(dependency.id) && dependency.id !== CHECKSUM_DEPENDENCY.id,
  );
  const commandDependencies = otherDependencies.filter(
    (dependency): dependency is RuntimeDependencyDefinition & { check: { type: "command" } } =>
      dependency.check.type === "command",
  );
  // Any dependency that is neither a plain "command" check, the checksum
  // alternative, nor the archive-format command falls back to a generic
  // fail-fast gate. With today's dependency set this list is always empty and
  // this section renders nothing.
  const genericDependencies = otherDependencies.filter(
    (dependency) => dependency.check.type !== "command",
  );

  // Matched by id, not by `check.type === "any-command"`: a future
  // any-command dependency unrelated to checksums must not be picked up here.
  const checksumDependency = resolvedDependencies.dependencies.find(
    (dependency) => dependency.id === CHECKSUM_DEPENDENCY.id,
  );
  if (!checksumDependency || checksumDependency.check.type !== "any-command") {
    throw new Error("expected the checksum dependency in resolvedDependencies");
  }
  const [checksumCommandA, checksumCommandB] = checksumDependency.check.commands;
  if (!checksumCommandA || !checksumCommandB) {
    throw new Error("expected exactly two checksum alternative commands");
  }

  // The dependency matching this config's selected archive format is present
  // in resolvedDependencies; only the non-selected format's command name
  // still has to come from the static map (see ARCHIVE_DEPENDENCY_IDS above).
  const selectedArchiveDependency = resolvedDependencies.dependencies.find((dependency) =>
    ARCHIVE_DEPENDENCY_IDS.has(dependency.id),
  );
  if (!selectedArchiveDependency) {
    throw new Error("expected an archive-format dependency in resolvedDependencies");
  }
  const archiveCommandNames = {
    ...ARCHIVE_FORMAT_COMMAND_NAMES,
    [config.archive.format]: commandNameOf(selectedArchiveDependency),
  };

  const bodyLines = [
    commandDependencies.map(renderGateLine).join("\n"),
    genericDependencies.map(renderGateLine).join("\n"),
  ].filter((lines) => lines.length > 0);

  return `require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "$1 is required"
}

${renderPlanDependencies(context)}check_runtime_dependencies() {
${bodyLines.join("\n")}
  case "$ARCHIVE_FORMAT" in
    tar.gz) require_command ${shellLiteral(archiveCommandNames["tar.gz"])} ;;
    zip) require_command ${shellLiteral(archiveCommandNames.zip)} ;;
    *) fail "unsupported archive format: $ARCHIVE_FORMAT" ;;
  esac
  if command -v ${shellLiteral(checksumCommandA)} >/dev/null 2>&1; then
    CHECKSUM_COMMAND=${shellLiteral(checksumCommandA)}
  elif command -v ${shellLiteral(checksumCommandB)} >/dev/null 2>&1; then
    CHECKSUM_COMMAND=${shellLiteral(checksumCommandB)}
  else
    fail "${checksumCommandA} or ${checksumCommandB} is required"
  fi
}

`;
}

/**
 * The `--dry-run` gate. Selection is by declared stage over the whole resolved
 * list, so a dependency is checked exactly when plan resolution will reach it:
 * the archive-format and checksum dependencies are install-stage and drop out
 * on their own, rather than by being named here as exceptions.
 *
 * The `latest-tag-resolution` stage is gated on `$release_source` at runtime
 * and emitted only for a `{version}` archive template, because that is the one
 * shape whose latest plan resolution fetches the checksum index. A pinned
 * dry-run of the same installer, and every dry-run of a versionless template,
 * touch neither the network nor a temporary directory.
 */
function renderPlanDependencies({ resolvedDependencies, templateSegments }: RenderContext): string {
  const byStage = (stage: RuntimeDependencyStage) =>
    resolvedDependencies.dependencies.filter((dependency) => dependency.stage === stage);

  // `:` keeps the body non-empty: a compound body with no commands is a shell
  // parse error, so a future dependency set with no plan-stage entry would
  // otherwise emit an installer that does not run at all rather than failing
  // here in the generator.
  const planLines = byStage("plan").map(renderGateLine);
  const planBody = planLines.length > 0 ? planLines : ["  :"];
  const tagResolutionLines = byStage("latest-tag-resolution").map(renderGateLine);

  const resolvesLatestTag = templateUsesPlaceholder(templateSegments, "version");
  const tagResolutionBlock =
    resolvesLatestTag && tagResolutionLines.length > 0
      ? `  if [ "$release_source" = latest ]; then
${tagResolutionLines.map((line) => `  ${line}`).join("\n")}
  fi
`
      : "";

  return `check_plan_dependencies() {
${planBody.join("\n")}
${tagResolutionBlock}}

`;
}
