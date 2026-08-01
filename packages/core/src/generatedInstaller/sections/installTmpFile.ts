/**
 * Owns the $install_tmp lifecycle: an unpredictable temporary file inside
 * $INSTALL_DIR that stages the binary via cp/chmod/mv, and the best-effort
 * cleanup that removes it (and $tmpdir) on failure, signal, or normal exit.
 */
export function renderCleanup(): string {
  return `cleanup() {
  if [ -n "\${install_tmp:-}" ]; then
    rm -f "$install_tmp"
  fi
  if [ -n "\${tmpdir:-}" ]; then
    rm -rf "$tmpdir"
  fi
}

cleanup_on_signal() {
  cleanup
  exit 1
}

`;
}

/**
 * Installs the traps that run cleanup(): EXIT covers normal completion and
 * fail()'s exit 1, while HUP/INT/TERM run cleanup then exit non-zero
 * themselves, which in turn fires the EXIT trap. cleanup() tolerates that
 * double execution: rm -f/-rf are no-ops once their target is already gone.
 */
export function renderCleanupTrap(): string {
  return `  trap cleanup EXIT
  trap cleanup_on_signal HUP INT TERM
`;
}

/**
 * Places $extracted_binary at $install_path via a temporary file created in $INSTALL_DIR with an unpredictable name, so a failed copy/chmod/mv never clobbers an existing binary and never leaves a guessably-named file behind. $install_path is the destination resolve_install_plan settled on, so the install writes where the plan said it would.
 *
 * mktemp creates the file mode-0600, so mode is fixed to 755 explicitly rather than relying on the source file's mode, cp's mode-preservation behavior, or the invoking shell's umask. See docs/adr/20260710T175612Z_installed-binary-permission-mode.md for why 0755 (not +x, not 0750) was chosen.
 *
 * install_tmp is cleared once mv succeeds, so cleanup() no longer targets the installed binary.
 */
export function renderInstallBinary(): string {
  return `install_binary() {
  # mv moves a file *into* an existing directory instead of replacing it, so a
  # directory at the destination would otherwise leave the install reporting
  # success with nothing installed and an orphaned 0755 file inside it. This is
  # not the existing-target policy of issue #37 — a symlink or any other
  # non-regular type is still replaced — only the one destination type mv cannot
  # overwrite at all.
  [ ! -d "$install_path" ] || fail "install target is a directory: $install_path"

  mkdir -p -- "$INSTALL_DIR" || fail "failed to create install directory: $INSTALL_DIR"

  install_tmp=$(mktemp -- "$INSTALL_DIR/.$BINARY_NAME.tmp.XXXXXX") \\
    || fail "failed to create temporary install file in $INSTALL_DIR"

  cp -- "$extracted_binary" "$install_tmp" \\
    || fail "failed to copy binary to temporary install path"

  # -- must precede 755: BSD chmod (macOS) stops option parsing at the first
  # operand, so "chmod 755 -- ..." treats -- as a filename, not a terminator.
  chmod -- 755 "$install_tmp" \\
    || fail "failed to set binary mode"

  mv -- "$install_tmp" "$install_path" \\
    || fail "failed to place binary in install directory"

  install_tmp=
}

`;
}
