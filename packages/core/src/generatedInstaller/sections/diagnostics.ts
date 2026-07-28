/**
 * Every non-error progress, status, and completion message goes through `log`,
 * so the installer's public stdout stays empty for a plain install and a caller
 * can capture it as command output (issue #49). Routing them through one helper
 * rather than appending `>&2` per call site is what makes that suppressible
 * later — a `--quiet` would have a single place to silence, while `fail` and the
 * result of an explicit query option stay unaffected.
 *
 * Joining the arguments with `$*` keeps the message a single `printf` operand,
 * so a message containing a `%` is printed literally rather than read as a
 * conversion specification.
 */
export function renderLog(): string {
  return `log() {
  printf '%s\\n' "$*" >&2
}

`;
}

/**
 * `$1` is the headline; any further arguments are printed below it as indented
 * detail lines. Callers therefore pass diagnostics as separate arguments rather
 * than embedding newlines in the message, which keeps the indentation of every
 * generated diagnostic decided here instead of at each call site.
 *
 * One space marks a detail line as a continuation of the headline directly above
 * it. This is deliberately not the two-space indentation the CLI's config
 * diagnostics use: those indent keyed `reason:`/`expected:` lines nested under a
 * per-path heading, a level of structure a runtime failure does not have.
 *
 * `fail` is the installer's only error path, so it stays total: a call with no
 * arguments must still exit 1 with an installerer-prefixed line rather than
 * abort with a shell "parameter not set" error, whose exit status differs per
 * shell (2 under dash) and would silently break the exit-status contract.
 */
export function renderFail(): string {
  return `fail() {
  printf '%s\\n' "installerer: \${1-unexpected failure}" >&2
  [ "$#" -eq 0 ] || shift
  for detail in "$@"; do
    printf ' %s\\n' "$detail" >&2
  done
  exit 1
}

`;
}
