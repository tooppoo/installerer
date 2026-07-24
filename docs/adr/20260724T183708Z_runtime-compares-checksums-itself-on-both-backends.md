# The Generated Runtime Compares Checksums Itself on Both Backends

- Status: Accepted
- Created: 2026-07-24T18:37:08Z

## Context

The generated runtime verifies the downloaded archive with whichever checksum command the host provides, preferring `sha256sum` and falling back to `shasum`.
Until now the two backends verified differently: the `sha256sum` branch piped a synthesized check line into `sha256sum -c -` and let that command decide, while the `shasum` branch computed a digest and compared it in the shell.

[Issue #43](https://github.com/tooppoo/installerer/issues/43) made each checksum failure report itself instead of collapsing into a mismatch, and [the generated installer runtime guide](../guide/generated-installer-runtime.md#checksum-verification) documents that contract for users.
`sha256sum -c` cannot support it.
It reports a read failure, an unusable input, and a real digest mismatch with the same nonzero exit status, so the branch that essentially every Linux host selects reported a broken checksum command or an unreadable archive as `archive checksum mismatch` — telling users their download was tampered with when the problem was on their own host.
The `shasum` branch had already been changed to avoid exactly this conflation, which left the documented contract true only for the fallback backend.

## Decision

The generated runtime must obtain a digest from the checksum command and perform the comparison itself, on both backends.
`verify_sha256` invokes `sha256sum "$archive_path"` or `shasum -a 256 "$archive_path"`, guards that invocation so a nonzero status fails as `failed to compute archive checksum`, strips the filename column with the POSIX `${actual_checksum%% *}` expansion, and compares the remaining digest against `$expected_checksum`.
The runtime must not delegate the comparison to `sha256sum -c` or any other checking mode that signals compute failure and mismatch identically.

This is behavior-preserving for accept and reject outcomes.
`resolve_expected_checksum` guarantees `$expected_checksum` is 64 lowercase hexadecimal characters before the archive is downloaded, and GNU and BusyBox `sha256sum` both emit lowercase, so the byte comparison reaches the same verdict `-c` did.
What changes is which failures are distinguishable.

Two consequences of the shape are recorded here so they are not undone as incidental:

- Neither command may be piped into `awk` or any other filter, because a pipeline reports only its last command's status and would re-mask the compute failure.
- Both invocations pass `--` before the path.
  The old `-c` form fed the path through stdin, where it was always a filename; as an argument a leading `-` is an option, which a relative `TMPDIR` beginning with `-` would produce.
  This matches how the rest of the runtime already terminates options at every argv boundary it controls.
- `resolve_expected_checksum` re-validates the normalized value with `is_valid_sha256_hex` rather than inferring success from the `printf`-into-`tr` pipeline, which reports only `tr`'s status.
  The invariant the comparison depends on is therefore enforced, not assumed.

## Alternatives Considered

### Document the asymmetry instead of removing it

Rejected: the guide would have had to say that the runtime separates compute failure from mismatch only on the backend almost no Linux host selects.
The misdiagnosis it describes is the most alarming one the installer can produce, and it points users at the release rather than at their host.

### Keep `sha256sum -c` and inspect its output to classify the failure

Rejected: `-c` output is a human-facing report whose wording is not contractual across GNU and BusyBox, so classification would depend on parsing text that may change.
Computing a digest and comparing it needs no output parsing and makes both backends one code path.

## Consequences

### Positive Consequences

- The error contract in [the generated installer runtime guide](../guide/generated-installer-runtime.md#checksum-verification) is now backend-independent, as it was already written to be.
- Dropping the `printf ... | sha256sum -c -` pipeline also stops masking `printf`'s status, and removes the need to render the archive path into a check line — a form whose escaping rules are the reason `-c` has a `\`-prefixed variant at all.
- Lowercase normalization became observable from the `sha256sum` backend, because that backend now compares bytes.
  [The reportage checksum suite](../../e2e/checksumFormatValidation.repor) can prove normalization, which [the expansion ADR](20260724T080142Z_reportage-e2e-expansion-to-checksum-format-contract.md) recorded as impossible under the previous shape.
  That ADR's fidelity limit on backend _selection_ is unaffected and still holds.

### Negative Consequences

- The runtime now owns a comparison that a well-known tool used to own, so the digest-splitting expansion and the lowercase invariant are the project's to keep correct.
  Both are asserted in the generated-script invariants and in the Bun e2e.

### Neutral Consequences

- Both backends run one command and one comparison, so the per-backend `case` arms differ only in the command invoked.
