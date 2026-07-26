/**
 * Extracts $BINARY_PATH_IN_ARCHIVE from $archive_path into $extract_dir and
 * leaves the validated result in $extracted_binary for install_binary().
 *
 * Which entry may be extracted is settled from a name-only listing before
 * tar/unzip writes anything (issue #39): an archive carrying two entries an
 * extraction would accept for the configured path has no single answer to which
 * one is the binary, and extraction order and backend decide it differently, so
 * the ambiguity is rejected instead of being resolved by whichever entry happens
 * to land last. The extracted result's type is then checked on the filesystem
 * rather than read out of the listing, because that is the object
 * install_binary() copies.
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
  # The listing is echoed from the file rather than the command being piped into
  # tee: a pipeline reports only its last command's status, and fail() inside a
  # pipeline component runs in a subshell, so a listing failure would neither be
  # detected nor stop the install. Reading the file back keeps that failure on
  # the command itself and keeps this print unable to change the verdict.
  #
  # Control characters are removed first because entry names are Release
  # content, and this goes to a terminal. tr is already required for URL
  # encoding, so echoing the listing costs no new dependency.
  printf '%s\\n' "installerer: archive entries:"
  tr -d '\\000-\\010\\013\\014\\016-\\037\\177' < "$listing_path"
}

require_unique_archive_entry() {
  # Two counts, because the name the runtime demands and the names an extraction
  # would accept are not the same set. Exact counts entries stored under exactly
  # the configured path; total also counts entries that only spell it
  # differently, because BSD tar matches those for the configured path while GNU
  # tar matches none of them. Counting exact names alone would let an archive
  # holding two such spellings pass as unique and then let extraction order pick
  # the winner on macOS — the ambiguity this check exists to reject.
  #
  # The normalization mirrors what libarchive's matcher does, as a rule rather
  # than a list of examples: it skips a "." component anywhere in the name, not
  # only a leading one, and collapses redundant slashes. It does not strip a
  # leading "/", resolve "..", or fold case, and neither does this — all three
  # tools already refuse to match those, and folding case would over-reject an
  # archive holding two legitimately distinct names. A trailing "/" is left
  # alone too: libarchive treats it as a directory marker whatever the entry's
  # type, so such an entry extracts as a directory and is caught by the
  # regular-file test below instead.
  #
  # The listing is redirected in rather than passed as an operand: an operand of
  # the form identifier=value is a variable assignment to awk, not a file. It is
  # also not piped into awk, because a pipeline reports only awk's status, so a
  # listing command that died partway through would surface as a missing or
  # unique entry instead of as itself.
  #
  # Every comparison concatenates "" first. Values awk received through -v and
  # fields that look numeric are numeric strings, so a plain == between two of
  # them compares numerically: without the concatenation a configured path of
  # "100" would equal an entry named "1e2" and differ from an entry named
  # "100.0" only numerically. The path reaches awk exclusively through -v, never
  # through the program text, and -v's escape expansion is safe because
  # validate_binary_path_in_archive already rejected backslashes.
  #
  # A GNU tar listing escapes a newline inside an entry name, while BSD tar and
  # unzip print it raw and so split one entry across two records. That can only
  # add records, so it may reject a unique archive or count a name that no
  # extraction will find; it can never hide a second real entry.
  list_archive_entries
  archive_entry_counts=$(awk -v path="$BINARY_PATH_IN_ARCHIVE" '
    {
      name = $0
      gsub(/\\/\\/+/, "/", name)
      while (name ~ /^\\.\\//) name = substr(name, 3)
      # Looped, not a single gsub: the "/./" in "a/././b" overlap, so one pass
      # leaves "a/./b" behind. Each pass shortens the name, so this terminates.
      while (name ~ /\\/\\.\\//) gsub(/\\/\\.\\//, "/", name)
      sub(/\\/\\.$/, "", name)
      if (($0 "") == (path "")) {
        exact = exact + 1
        total = total + 1
      } else if ((name "") == (path "")) {
        total = total + 1
      }
    }
    END { print (exact + 0) " " (total + 0) }
  ' < "$listing_path") \\
    || fail "failed to scan the archive listing for $BINARY_PATH_IN_ARCHIVE"
  # A count string with no space at all would survive both expansions unchanged
  # and read as "1 1" when awk printed only "1", the one malformed shape that
  # would proceed rather than fail.
  case "$archive_entry_counts" in
    *' '*) ;;
    *) fail "failed to scan the archive listing for $BINARY_PATH_IN_ARCHIVE" ;;
  esac
  exact_entry_matches=\${archive_entry_counts% *}
  total_entry_matches=\${archive_entry_counts#* }
  # String comparisons, not -eq: a count awk failed to produce would make an
  # arithmetic test error out mid-condition, and every branch here has to end in
  # either a proven-unique entry or a fail.
  [ "$total_entry_matches" != "0" ] || fail "archive entry not found: $BINARY_PATH_IN_ARCHIVE"
  [ "$total_entry_matches" = "1" ] \\
    || fail "archive contains $total_entry_matches entries matching $BINARY_PATH_IN_ARCHIVE: expected exactly one"
  [ "$exact_entry_matches" = "1" ] \\
    || fail "archive stores $BINARY_PATH_IN_ARCHIVE under an equivalent path spelling, not under that exact name"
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
