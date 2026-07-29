/**
 * Body fragment of execute_install_plan(); composed in installFlow.ts.
 *
 * Completion is a status message, not a command result, so it goes through
 * `log` to stderr like every other non-error message (issue #49). A caller that
 * needs the installed path in a machine-readable form asks for it explicitly
 * rather than parsing this line out of the install flow's output.
 *
 * The path is `$install_path`, the same value `print_install_plan` reports as
 * the plan's install path, so what a dry-run promised and what an install
 * reports are one variable rather than two spellings of it.
 */
export function renderInstallCompletionMessage(): string {
  return `  log "installed $BINARY_NAME to $install_path"
`;
}
