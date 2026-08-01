# Dry Run Resolves The Install Plan The Install Executes

- Status: Accepted
- Created: 2026-07-29T18:49:08Z

## Context

A generated installer decided everything about an install while performing it. `install_latest` and `install_pin` each detected the target, resolved the asset architecture label, rendered the archive filename, built the release URLs, and then downloaded, verified, extracted, and placed the binary — in one uninterruptible run. Nothing could be inspected first: the only way to learn which release asset would land where was to let it land.

[Issue #59](https://github.com/tooppoo/installerer/issues/59) asks for `--dry-run` to close that gap. The requirement that makes it more than a print statement is that its output must describe _the install that would follow_, not a second, parallel description of one. A dry-run whose asset name or URL could differ from the real install's would be worse than no dry-run at all, because it would be trusted.

Two further constraints shaped the design.

**Network access.** A dry-run that reaches out for information a real install would not is a surprise, and a dry-run that cannot resolve information the install needs is incomplete. Which of the two applies is not a free choice: it follows from `archive.nameTemplate`, exactly as [the latest install semantics](../guide/install-semantics.md#latest-install-semantics) already defines. A pinned install and a versionless template's latest install both build every URL from config and arguments; a `{version}` template's latest install cannot name its own archive file until it has read the checksum index.

**Runtime dependencies.** The pre-install gate required every command the whole install needs. Applying it unchanged to a dry-run would refuse to show a plan on a host missing `tar` — a command a dry-run never runs.

The existing install target policy is a fourth input. [Issue #37](https://github.com/tooppoo/installerer/issues/37) defines it — only an absent path or a regular file may be written over — but the install flow does not enforce it yet, so a decision was needed about what a dry-run does with a destination that policy rejects.

## Decision

Plan resolution is separated from plan execution, and `--dry-run` and an actual install run the same resolution.

The runtime is structured as four functions, in this order:

```sh
resolve_install_plan   # release source, tag, target, asset name, URLs, destination state
validate_install_plan  # the destination policy verdict
print_install_plan     # the plan, to stdout
execute_install_plan   # download, verify, extract, place
```

`main` always calls `resolve_install_plan`. `--dry-run` then prints and validates and exits; an install calls `execute_install_plan` instead. `install_latest` and `install_pin` are gone: the branch between a latest and a pinned release is now a `$release_source` branch _inside_ plan resolution, which is what makes "the same resolution" a structural property rather than a convention two functions have to keep.

**Network access follows the template shape**, and it does so because resolution is shared rather than because a dry-run was given its own rule:

- A pinned dry-run makes no request. The tag came from `--version`.
- A versionless template's latest dry-run makes no request. Its URLs are `latest/download` URLs, and no release tag is involved. The plan reports its resolved version as `not resolved by design`, which is a statement about the configured template, not about a lookup that failed.
- A `{version}` template's latest dry-run fetches the checksum index, and only the checksum index. The tag-specific archive and checksum URLs are built from the resolved tag and left unrequested.

**A dry-run is free of side effects on the install destination.** It creates no install directory, writes no install target, downloads nothing, and runs no post-install processing. The `{version}` latest case's temporary directory is the single exception, and it is removed on any exit by the same `cleanup` trap an install uses.

**The dependency gate is staged.** Each runtime dependency declares the earliest stage that invokes it — `plan`, `latest-tag-resolution`, or `install` — and `check_plan_dependencies` gates on the stages a dry-run will actually reach. A `{version}` template's latest dry-run additionally requires the tag-resolution stage at runtime, because that is the branch that fetches. A host without `tar` can still be shown a plan.

**The plan goes to stdout; everything else goes to stderr**, per [the stdout/stderr contract](20260728T143536Z_generated-installer-stdout-stderr-contract.md). The output is human-readable with a fixed field order. It is deliberately _not_ a stable machine-readable API: [issue #60](https://github.com/tooppoo/installerer/issues/60) owns machine-readable URL output, and a JSON form of the whole plan remains open.

**The destination policy verdict is a dry-run-only rejection.** `inspect_destination` classifies the target as `absent`, `regular-file`, `symlink`, `directory`, or `other`, and plans `create`, `replace`, or `reject` accordingly. A `reject` makes `--dry-run` exit non-zero, after printing the plan — the exit status carries the verdict, and the result the caller asked for is not demoted to a diagnostic. The actual install ignores the verdict and still replaces a symlink or any other non-regular type it finds. Enforcing the policy there changes an install's observable behavior for users who currently replace a symlinked target successfully, and that is issue #37's decision to make.

A directory destination is the one exception, and it is a bug fix rather than a policy: `mv` moves a file _into_ an existing directory instead of over it, so an install over a directory reported success, installed nothing, and stranded a mode-0755 temporary file inside it. `install_binary` now rejects a directory destination outright. Nothing else about the install's overwrite behavior changes.

`--dry-run` combines with `--version` and `--install-dir`, and is refused with `--requirements` / `--check-requirements`. Those two are terminal introspection options that never resolve a plan, so combining them with one would ask for two unrelated outputs on the same stdout.

The runtime behavior is documented in [the generated installer runtime guide](../guide/generated-installer-runtime.md#dry-run-and-the-install-plan).

## Alternatives Considered

### Give `--dry-run` its own resolution path

Rejected. It is the one design the requirement rules out. Two paths agree only for as long as someone keeps them in step, and the failure mode is silent: a plan that names the wrong asset looks exactly like a plan that names the right one.

### Report the destination policy verdict without failing on it

A dry-run could print `planned action: reject` and still exit `0`, which would match the actual install's current behavior exactly. Rejected because it makes the exit status useless for the case a caller most needs it for. A plan that names no installable destination is not a plan a script should proceed on, and `--dry-run`'s contract is that `0` means every check it could run passed and a complete plan was resolved.

The cost is accepted and stated: until issue #37 lands, a dry-run is stricter than the install it describes. The asymmetry errs in the safe direction — it refuses to promise an install that would destroy a symlink or fail on a directory — whereas the reverse would have a dry-run bless something the policy forbids.

### Enforce the destination policy in the install too

This would remove the asymmetry above, and is where the project is heading. Rejected here as scope: it changes what an existing installer does to an existing destination, which is a user-visible behavior change that deserves its own decision and its own release note rather than arriving as a side effect of adding an inspection option.

### Let a dry-run resolve the latest tag for every template shape

A `{version}` template's dry-run already fetches the checksum index, so a versionless template's could fetch it too and report a real tag instead of `not resolved by design`. Rejected because that tag would be information the install never uses: a versionless latest install downloads from `latest/download` and never learns which release answered. Reporting it would describe a resolution the install does not perform, which is the same class of divergence as a separate dry-run path.

### Keep the full dependency gate for `--dry-run`

Rejected. Refusing to show a plan because `tar` is missing inverts the option's purpose — inspecting what an install would do is most useful on a host where the install cannot yet run. Staging the dependencies also puts the stage in the typed definitions (see [the typed runtime dependency definitions ADR](20260703T171202Z_typed-runtime-dependency-definitions.md)) rather than in a hand-maintained list inside the generator, so a dependency added later cannot be silently mis-gated.

### Make the plan output a stable machine-readable contract

Rejected as premature. The fields a machine consumer needs are not settled, and issue #60's `--print-*` options may serve most of that need with a far narrower contract. Committing to a parseable format now would freeze a first guess; the field order is deterministic, so the output is predictable in practice without being promised across versions.

## Consequences

### Positive Consequences

- A caller can see the release asset, the URLs, the install path, and what would happen to the existing target before anything is downloaded or written.
- The plan and the install cannot disagree, because there is only one resolution.
- The `{version}` latest install's checksum-index fetch is now the only remote read reachable from plan resolution, which is a property static analysis can check rather than a convention. `assertDryRunSideEffectFreedom` in [the static assertions](../../packages/core/test/helpers/staticAssertions.ts) walks the generated script's call graph from the dry-run entry points and fails if download, verification, extraction, or placement is reachable at all.
- Issue #60's URL output and [issue #65](https://github.com/tooppoo/installerer/issues/65)'s install-flow deduplication both have a resolved plan to build on rather than two flows to reconcile.
- The duplication between `install_latest` and `install_pin` — target detection, label resolution, workspace setup, URL construction — is gone.

### Negative Consequences

- Until issue #37 lands, `--dry-run` can reject a symlink or other non-regular destination the install would happily replace. A caller gating an install on a successful dry-run therefore refuses installs that would currently succeed.
- An install over a directory destination now fails where it previously exited `0`. That path installed nothing either way, so no working install breaks, but a caller that read the exit status as "the binary is in place" now sees the truth instead of a false success.
- A dry-run's verdict is a snapshot. The latest release and the destination's state can both change between the dry-run and the install, so a successful dry-run does not guarantee a successful install. Nothing reserves either.
- `inspect_destination` cannot distinguish "absent" from "not stattable". Every `test` probe fails closed, so a destination under a directory that denies search is reported as `absent` / `create`, and an unwritable existing file as `regular-file` / `replace`. A dry-run therefore does not prove the install directory is writable — that stays a runtime premise, listed under `--check-requirements`'s `Not checked:` section.
- A `{version}` template's latest dry-run is not offline. On a host without network access it fails rather than printing a partial plan; `--offline-dry-run` is out of scope.
- The plan's format may change without a deprecation cycle. A caller parsing it today has no compatibility promise.

### Neutral Consequences

- `install_latest` and `install_pin` no longer exist in generated installers. The names survive as the two modes of [the archive template validation graphs](../design/archive-template-validation.md), which describe latest versus pinned resolution rather than the shell functions.
- The completion message and the plan's install path are now the same `$install_path` variable, so the path an install reports is the path its plan named.
