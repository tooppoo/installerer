# Generated Installer stdout/stderr Contract

- Status: Accepted
- Created: 2026-07-28T14:35:36Z

## Context

The generated installer used stdout for two unrelated purposes. It was the process's public output, read by whoever ran `install.sh`, and it was also how a shell function returns a string: `detect_target()`, `resolve_asset_arch_label()`, and their neighbours print their result so a caller can capture it with `value=$(helper ...)`.

The public half carried whatever the install had to say — the requested URL, the resolved release tag, the install source, the completion message — mixed together with three directory and archive listings: `ls -la "$tmpdir"` after each download, the archive entry listing, and `ls -laR "$extract_dir"` after extraction. A caller could not read the installer's stdout as output, because there was no rule saying what would be on it.

That blocks the options planned on top of this runtime. [Issue #59](https://github.com/tooppoo/installerer/issues/59) (`--dry-run`) and [issue #60](https://github.com/tooppoo/installerer/issues/60) (`--print-*`) both need to put a machine-readable result on stdout, and neither can define one while an ordinary install is already printing prose there. [Issue #49](https://github.com/tooppoo/installerer/issues/49) settles the stream classification those options will inherit, and defers their formats and schemas to themselves.

The listings were a second, separate problem. Archive entry names are Release content, so the listing print needed a `tr -d` control-character scrub before it reached a terminal, and both `ls` invocations made `ls` a declared runtime dependency of every generated installer.

## Decision

A generated installer's stdout carries only what the caller explicitly asked for.

- A normal install **must** expose an empty stdout, on success and on failure alike. Progress, status, warnings, the completion message, and errors **must** go to stderr.
- The explicit display and query options **must** write their result to stdout: `--help`, `--requirements`, and `--check-requirements`. `--check-requirements` **must** keep its result on stdout when a missing dependency makes it exit non-zero — the exit status carries the verdict, and the result is not demoted to a diagnostic because of it.
- An option error **must** leave stdout empty. The whole diagnostic, including the usage text an unknown option prints, goes to stderr.
- Shell functions whose stdout is their return value are outside this contract. Their stdout is consumed by the calling command substitution and **must not** reach the invoking process. A function with both a value and a diagnostic to emit **must** write only the value to stdout.

Every non-error message goes through a single `log` helper, and every error through the existing `fail`:

```sh
log() {
  printf '%s\n' "$*" >&2
}
```

The temporary directory, archive entry, and extracted directory listings **must not** be printed at all.

`--quiet` and `--verbose` are not part of this decision. What this decision fixes is the seam they would need: a future `--quiet` suppresses `log` and nothing else, leaving `fail` and the results of the display and query options alone.

The runtime behavior is documented in [the generated installer runtime guide](../guide/generated-installer-runtime.md#output-streams).

## Alternatives Considered

### Redirect the listings to stderr instead of removing them

Rejected. Redirecting satisfies the stdout rule while leaving the real problem: an archive may hold any number of entries, so the listing is unbounded output that a normal install has no use for, and it is Release-controlled text printed to a terminal. Removing it also removes the `tr -d` control-character scrub it needed and the `ls` dependency it justified, neither of which a redirect would have.

### Keep the completion message on stdout as the installed path

The completion message names the installed binary's path, which is the one piece of install output a caller might plausibly want to capture. Rejected because parsing it out of `installed <name> to <path>` is exactly the fragile contract this decision exists to replace: a caller that needs the path should ask for it through a `--print-*` option (issue #60), which can define its own format.

### Add `--quiet` in the same change

Rejected as scope. Suppressing non-error output raises its own questions — which warnings survive `--quiet`, and how a suppressed run reports partial progress — that are independent of which stream a message goes to. Routing every non-error message through one helper is what makes that decision implementable later without revisiting each call site.

## Consequences

### Positive Consequences

- A caller can capture the installer's stdout and treat anything on it as a requested result, so issues #59 and #60 have a stream to define their output on.
- The three listings can no longer expose Release-controlled entry names to a terminal, and `ls` is no longer a runtime dependency of any generated installer.
- A future `--quiet` has one function to silence.

### Negative Consequences

- A caller that scraped the completion message or the resolved version from stdout must read stderr instead. Generated installers carry no cross-version output guarantee, and no format was documented as a contract before this decision, but the observable behavior does change.
- Redirecting a whole install to a file now needs `2>&1`; `install.sh > log.txt` captures nothing.

### Neutral Consequences

- Interactive runs are unchanged in practice: a terminal shows stdout and stderr together, minus the three listings.
