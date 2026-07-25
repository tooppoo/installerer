/**
 * Extracts $BINARY_PATH_IN_ARCHIVE from $archive_path into $extract_dir and
 * leaves the validated result in $extracted_binary for install_binary().
 *
 * Which entry may be extracted is settled from a name-only listing before
 * tar/unzip writes anything (issue #39): an archive carrying two entries under
 * the configured path has no single answer to which one is the binary, and
 * extraction order and backend decide it differently, so the ambiguity is
 * rejected instead of being resolved by whichever entry happens to land last.
 * The extracted result's type is then checked on the filesystem rather than
 * read out of the listing, because that is the object install_binary() copies.
 */
export function renderExtractArchive(): string {
  return `list_archive_entries() {
  case "$ARCHIVE_FORMAT" in
    tar.gz)
      tar -tzf "$archive_path" > "$listing_path" \\
        || fail "failed to list tar.gz archive entries"
      ;;
    zip)
      unzip -Z1 "$archive_path" > "$listing_path" \\
        || fail "failed to list zip archive entries"
      ;;
    *)
      fail "unsupported archive format: $ARCHIVE_FORMAT"
      ;;
  esac
}

require_unique_archive_entry() {
  list_archive_entries
  # The listing goes through a file rather than a pipeline into awk: a pipeline
  # reports only awk's status, so a listing command that died partway through
  # would be reported as a missing or unique entry instead of as itself.
  #
  # $0 == path is whole-record equality — never a regex, index(), or glob — so
  # the configured path can only ever name itself. awk's -v expands escape
  # sequences in the value, which is safe because
  # validate_binary_path_in_archive already rejected backslashes.
  archive_entry_count=$(awk -v path="$BINARY_PATH_IN_ARCHIVE" '$0 == path { count = count + 1 } END { print count + 0 }' "$listing_path") \\
    || fail "failed to scan the archive listing for $BINARY_PATH_IN_ARCHIVE"
  case "$archive_entry_count" in
    1) ;;
    0) fail "archive entry not found: $BINARY_PATH_IN_ARCHIVE" ;;
    *) fail "archive contains $archive_entry_count entries named $BINARY_PATH_IN_ARCHIVE: expected exactly one" ;;
  esac
}

extract_archive() {
  require_unique_archive_entry
  mkdir -p "$extract_dir" || fail "failed to create extract directory"
  case "$ARCHIVE_FORMAT" in
    tar.gz)
      tar -xzf "$archive_path" -C "$extract_dir" -- "$BINARY_PATH_IN_ARCHIVE" \\
        || fail "failed to extract $BINARY_PATH_IN_ARCHIVE from tar.gz archive"
      ;;
    zip)
      unzip -q "$archive_path" "$BINARY_PATH_IN_ARCHIVE" -d "$extract_dir" \\
        || fail "failed to extract $BINARY_PATH_IN_ARCHIVE from zip archive"
      ;;
    *)
      fail "unsupported archive format: $ARCHIVE_FORMAT"
      ;;
  esac
  printf '%s\\n' "installerer: extracted files:"
  ls -laR "$extract_dir"

  # A symlink is rejected before the regular-file test so that a link is
  # reported as a link rather than as whatever its target happens to be, and so
  # a link pointing at a regular file outside $extract_dir cannot pass.
  extracted_binary="$extract_dir/$BINARY_PATH_IN_ARCHIVE"
  [ ! -L "$extracted_binary" ] || fail "archive binary entry must not be a symlink: $BINARY_PATH_IN_ARCHIVE"
  [ -f "$extracted_binary" ] || fail "archive binary entry is not a regular file: $BINARY_PATH_IN_ARCHIVE"
}

`;
}
