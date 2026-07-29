/**
 * Typed runtime dependency definitions for the generated installer (issue #75).
 *
 * These types carry semantic dependency information and a declarative check
 * strategy only — never raw shell. Web UI, the reusable Text/JSON renderers,
 * and the generated installer's `--requirements` / `--check-requirements`
 * all derive their content from a single `ResolvedRuntimeDependencies` value.
 */
export type RuntimeDependencyCheck =
  | { type: "command"; command: string }
  | { type: "all-commands"; commands: string[] }
  | { type: "any-command"; commands: string[] };

/**
 * The earliest stage of a generated installer's run that invokes a dependency
 * (issue #59). The stages are cumulative — an install performs plan resolution
 * first, and a `{version}` template's latest plan resolution performs the tag
 * resolution — so a stage names the point from which a dependency is needed,
 * not the only place it is used.
 *
 * `--dry-run` stops after plan resolution, so it gates on the stages it will
 * actually reach instead of on the whole list: a host missing only `tar` can
 * still be shown a plan.
 */
export type RuntimeDependencyStage = "plan" | "latest-tag-resolution" | "install";

export type RuntimeDependencyDefinition = {
  id: string;
  label: string;
  reason: string;
  stage: RuntimeDependencyStage;
  check: RuntimeDependencyCheck;
};

/**
 * Runtime premise categories: conditions the installer relies on but does not
 * (or cannot) check with a command-existence probe.
 */
export type RuntimePremise = "shell" | "network" | "filesystem";

export type RuntimePremiseEntry = {
  id: string;
  premise: RuntimePremise;
  label: string;
  description: string;
};

export type ResolvedRuntimeDependencies = {
  dependencies: RuntimeDependencyDefinition[];
  premises: RuntimePremiseEntry[];
};
