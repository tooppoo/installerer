/**
 * Checksum handling, split across the archive download (issue #43): the
 * expected value is looked up, format-checked, and normalized from
 * $checksum_path alone, and only the final comparison needs the downloaded
 * $archive_path. Both halves read variables resolve_install_plan() and
 * execute_install_plan() set.
 */
export function renderChecksumVerification(): string {
  return `is_valid_sha256_hex() {
  value=$1
  [ "\${#value}" -eq 64 ] || return 1
  # An explicit character list rather than [[:xdigit:]] or an a-f range: both a
  # named class and a bracket range are locale-dependent, and this must accept
  # exactly the same characters on every host.
  case "$value" in
    *[!0123456789ABCDEFabcdef]*) return 1 ;;
  esac
  return 0
}

# Runs before the archive download, so a checksum file that cannot verify
# anything costs no transfer and a malformed value is reported as itself
# instead of resurfacing later as a mismatch.
resolve_expected_checksum() {
  # The whole file is scanned rather than stopping at the first match: a second
  # row for the same asset means the Release artifact itself is inconsistent,
  # and which of the two an installer picks would otherwise depend on row order
  # (issue #44). The count decides before the token is inspected, so duplicate
  # rows fail as duplicates whether their checksums agree, differ, or are
  # malformed — the installer never picks one of them.
  #
  # The awk status is not reused as the "no row" verdict the way the replaced
  # END { exit 1 } did: an unreadable checksum file or an awk that died partway
  # exits nonzero too, and reporting either as a missing entry points a
  # maintainer at the Release instead of at the host.
  #
  # The checksum file is redirected in rather than passed as an operand, for the
  # same reason require_unique_archive_entry redirects its listing: an operand
  # of the form identifier=value is a variable assignment to awk, not a file,
  # and $checksum_path is $tmpdir-derived, so a relative TMPDIR holding an "="
  # before its first "/" would leave awk with no file to read and scanning the
  # installer's own standard input instead.
  checksum_scan=$(awk -v name="$archive_asset_name" '
    $2 == name { matches = matches + 1; digest = $1 }
    END { print (matches + 0) " " digest }
  ' < "$checksum_path") \\
    || fail "failed to scan the checksum file for $archive_asset_name"
  # A scan result with no space at all would survive both expansions below
  # unchanged and read as the single-match case, the one malformed shape that
  # would proceed rather than fail.
  case "$checksum_scan" in
    *' '*) ;;
    *) fail "failed to scan the checksum file for $archive_asset_name" ;;
  esac
  checksum_matches=\${checksum_scan% *}
  expected_checksum=\${checksum_scan#* }
  # String comparisons, not -eq: a count awk failed to produce would make an
  # arithmetic test error out mid-condition, and both branches here have to end
  # in either a proven-unique row or a fail.
  [ "$checksum_matches" != "0" ] || fail "checksum entry not found for $archive_asset_name"
  [ "$checksum_matches" = "1" ] || fail "duplicate checksum entries for $archive_asset_name"
  # Defence in depth against a later change to the lookup above rather than a
  # reachable input: under awk's default field splitting a record whose $2
  # equals a non-empty name always has a non-empty $1, and an empty asset name
  # is rejected before this runs.
  [ -n "$expected_checksum" ] || fail "checksum entry not found for $archive_asset_name"
  # The rejected value is Release content and is deliberately not echoed back;
  # the asset name and the expected shape are what a maintainer acts on.
  is_valid_sha256_hex "$expected_checksum" \\
    || fail "malformed checksum for $archive_asset_name: expected 64 hexadecimal characters"
  # Normalizing once here, not per backend, is what lets verify_sha256 compare
  # bytes whichever command the host provides. The result is re-validated
  # instead of trusting the assignment's status, which reports only tr's: a
  # printf that failed while tr succeeded on empty input would replace the
  # just-validated value with an empty one and surface later as a mismatch
  # instead of naming the real cause.
  expected_checksum=$(printf '%s' "$expected_checksum" | tr 'ABCDEF' 'abcdef')
  is_valid_sha256_hex "$expected_checksum" \\
    || fail "failed to normalize the expected checksum for $archive_asset_name"
}

# Both backends compute a digest and compare it below rather than delegating to
# sha256sum -c: -c reports a read or compute failure with the same nonzero
# status as a real mismatch, so the backend nearly every Linux host selects
# would report a broken checksum command as a tampered download. Comparing here
# costs nothing, because resolve_expected_checksum guarantees $expected_checksum
# is 64 lowercase hex and both commands emit lowercase.
verify_sha256() {
  # Neither command is piped into awk: a pipeline reports only its last
  # command's status, so the compute failure would be masked and reported as a
  # mismatch — the same error-class conflation the expected-value side avoids.
  # Both take -- because $archive_path is $tmpdir-derived and a relative TMPDIR
  # beginning with '-' would otherwise turn the path into an option.
  case "$CHECKSUM_COMMAND" in
    sha256sum)
      actual_checksum=$(sha256sum -- "$archive_path") \\
        || fail "failed to compute archive checksum"
      ;;
    shasum)
      actual_checksum=$(shasum -a 256 -- "$archive_path") \\
        || fail "failed to compute archive checksum"
      ;;
    *)
      fail "checksum command was not initialized"
      ;;
  esac
  # Both commands print "<digest>  <path>", so %% removing the longest match
  # from the first space onward leaves the digest. This POSIX expansion replaces
  # the awk the shasum branch used to pipe into, so observing the exit status
  # above costs no extra process. Both escape the line and prefix it with a
  # backslash when the path holds a newline or backslash; that form is not
  # decoded here, exactly as the replaced awk did not, and $archive_path only
  # takes it if TMPDIR itself does.
  actual_checksum=\${actual_checksum%% *}
  [ "$actual_checksum" = "$expected_checksum" ] || fail "archive checksum mismatch"
}

`;
}
