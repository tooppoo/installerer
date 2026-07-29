/**
 * Body fragment of download_and_install(); composed in installFlow.ts.
 *
 * Completion is a status message, not a command result, so it goes through
 * `log` to stderr like every other non-error message (issue #49). A caller that
 * needs the installed path in a machine-readable form asks for it explicitly
 * rather than parsing this line out of the install flow's output.
 */
export function renderInstallCompletionMessage(): string {
  return `  log "installed $BINARY_NAME to $INSTALL_DIR/$BINARY_NAME"
`;
}
