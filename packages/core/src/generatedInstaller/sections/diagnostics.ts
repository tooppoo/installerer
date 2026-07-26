/**
 * `$1` is the headline; any further arguments are printed below it as indented
 * detail lines. Callers therefore pass diagnostics as separate arguments rather
 * than embedding newlines in the message, which keeps the indentation of every
 * generated diagnostic decided here instead of at each call site.
 */
export function renderFail(): string {
  return `fail() {
  printf '%s\\n' "installerer: $1" >&2
  shift
  for detail in "$@"; do
    printf ' %s\\n' "$detail" >&2
  done
  exit 1
}

`;
}
