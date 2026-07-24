# Reportage e2e Expands to the Expected-Checksum Format Contract

- Status: Accepted
- Created: 2026-07-24T08:01:42Z

## Context

[The reportage e2e pilot ADR](20260724T013426Z_reportage-e2e-pilot-for-generated-installer.md) deliberately limited the pilot to three representative cases of the with-version tar.gz flow and stated that expansion beyond them requires a follow-up decision weighing observed fidelity against maintenance cost.
This ADR is that decision.

[Issue #43](https://github.com/tooppoo/installerer/issues/43) made the generated runtime validate the expected SHA-256 checksum's format and normalize it to lowercase before downloading the archive, and split `checksum entry not found` / `malformed checksum` / `archive checksum mismatch` into distinct errors.
Its central claim — that a malformed checksum costs no archive download — is a statement about which requests the runtime issues, which is exactly what the pilot's `curl` shim already records byte-exact and in order.
Review of that change asked whether the new cases could be expressed as `.repor` scenarios at all, so the question was settled by porting them and observing the result rather than by argument.

## Decision

Expand the reportage suite with [`e2e/checksumFormatValidation.repor`](../../e2e/checksumFormatValidation.repor), covering the expected-checksum format contract in four cases: malformed rejection by wrong length, malformed rejection by a non-hex character, uppercase acceptance, and the mismatch a well-formed but wrong value produces.

- Every case pins `--version v1.0.0`, so no checksum-index scan runs and `curl.log` contains only the requests the checksum flow itself makes.
  Each case publishes the archive in `served/` whether or not it expects a download, so the archive's absence from `curl.log` is evidence of a runtime decision rather than of a missing fixture.
- The pilot's framework is unchanged and is not restated here: the committed snapshot remains the system under test, the `curl` / `uname` / `installer` shims and their `reportage.kdl` registration are reused as they are, the suite stays Linux-only and may assume GNU coreutils, and it runs through the same `just e2e` recipe against the same provisioned reportage version.
- The `sha256sum` / `shasum` backend parity cases must stay in the Bun e2e.
  Selecting the fallback backend requires rewriting the snapshot's `CHECKSUM_COMMAND` assignment, which contradicts running the committed artifact as-is, and a PATH shim cannot hide the host's real `sha256sum` from `command -v`.
  This is the first concrete limit the pilot has hit, and it follows from using the snapshot as the system under test, not from reportage.
  Lowercase normalization falls under the same limit: GNU `sha256sum -c` accepts an uppercase digest by itself, so only the `shasum` backend's byte-exact compare can observe whether normalization happened.
  The `.repor` uppercase case therefore asserts acceptance, not normalization, and says so.
  ([The both-backends comparison ADR](20260724T183708Z_runtime-compares-checksums-itself-on-both-backends.md) later removed `sha256sum -c` from the runtime, which lifted this normalization limit; the backend-selection limit above is unaffected.)
- The Bun e2e keeps its own copy of every ported case.
  The two suites are additive evidence for each other until a decision to consolidate them is made.

Further expansion, or replacing the Bun e2e, still requires its own decision.

## Alternatives Considered

### Leave the checksum cases in the Bun e2e only

Rejected: the pilot exists to find where reportage's fidelity ends, and the checksum format contract is the first change since the pilot whose central assertion is about request order — the pilot's strongest form of evidence.
Declining to port it would have deferred the question the pilot was created to answer.

### Port the cases and delete the Bun e2e equivalents

Rejected: the Bun e2e runs the same cases against a freshly generated script under both checksum backends, which the snapshot-based suite cannot do.
Deleting them would trade coverage for deduplication while the pilot is still being evaluated.

### Record the expansion by editing the pilot ADR

Rejected: [the ADR README](README.md#updating-adrs) permits only typo, formatting, and link updates to an accepted ADR and forbids rewriting its decision.
The pilot ADR keeps its original scope statement and gains a link to this one.

## Consequences

### Positive Consequences

- The issue #43 contract is asserted by two independent harnesses, and the reportage suite states it in the form that matches the claim: an exact, ordered request log showing the archive was never fetched.
- The pilot now has a recorded fidelity limit rather than an open question, which is the input a later consolidate-or-abandon decision needs.

### Negative Consequences

- The overlap between the two harnesses widened: a change to a checksum error message, to the request order, or to the snapshot's asset naming now needs edits in both.
- The `.repor` cases assert error message text as literal strings, so message wording becomes load-bearing in a second place.

### Neutral Consequences

- The suite lives in its own `.repor` file rather than extending the pilot's, because `document file` metadata describes one whole file and the two suites document different subjects.
- The four cases assert against the snapshot's real config values (`tooppoo/rellog`, `checksums.txt`, asset label `x64`), like the pilot's cases, while the Bun e2e equivalents use its synthetic fixture config.
