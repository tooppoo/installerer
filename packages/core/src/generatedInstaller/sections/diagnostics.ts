/**
 * Every non-error progress, status, and completion message goes through `log`,
 * so a plain install exposes an empty stdout and a caller can read stdout as
 * command output (issue #49). One helper rather than a `>&2` per call site is
 * what keeps those messages suppressible together later, while `fail` and the
 * results of the explicit display and query options stay on their own paths.
 *
 * The format string is fixed, so a message containing a `%` is printed
 * literally instead of being read as a conversion specification.
 *
 * Call `log` with a single, already-assembled message. `"$*"` joins on the
 * first character of `IFS`, and the runtime runs under `IFS=/` inside
 * `is_valid_git_tag` and `validate_binary_path_in_archive`, so a call passing
 * several words would be joined with whatever `IFS` holds at that moment rather
 * than with spaces.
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
