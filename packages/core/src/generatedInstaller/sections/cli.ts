import { localInstallCommandExamples } from "../../installCommandExamples";
import { shellLiteral } from "../shell";

/**
 * `main()` owns argument parsing, option-combination rules, and the four-stage
 * install flow: resolve the plan, validate it, print it, execute it (issue
 * #59). `--dry-run` stops after the first three, so both flows reach the
 * install destination through the same resolution rather than through two
 * descriptions of it.
 *
 * `tmpdir` is initialized here because `setup_workspace` treats an empty value
 * as "no workspace yet" and the script runs under `set -u`. `release_source`
 * is decided here too, before the dependency gate, because which dependencies
 * a dry-run needs depends on it.
 */
export function renderMain(): string {
  return `main() {
  version=
  install_dir_raw=$DEFAULT_INSTALL_DIR
  saw_version=0
  saw_install_dir=0
  saw_requirements=0
  saw_check_requirements=0
  saw_dry_run=0
  tmpdir=

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --help)
        usage
        exit 0
        ;;
      --version)
        [ "$#" -ge 2 ] || fail "--version requires a value"
        version=$2
        saw_version=1
        shift 2
        ;;
      --install-dir)
        [ "$#" -ge 2 ] || fail "--install-dir requires a value"
        install_dir_raw=$2
        saw_install_dir=1
        shift 2
        ;;
      --dry-run)
        saw_dry_run=1
        shift
        ;;
      --requirements)
        saw_requirements=1
        shift
        ;;
      --check-requirements)
        saw_check_requirements=1
        shift
        ;;
      *)
        usage >&2
        fail "unknown argument: $1"
        ;;
    esac
  done

  if [ "$saw_requirements" -eq 1 ] || [ "$saw_check_requirements" -eq 1 ]; then
    if [ "$saw_version" -eq 1 ] || [ "$saw_install_dir" -eq 1 ] || [ "$saw_dry_run" -eq 1 ]; then
      fail "--requirements/--check-requirements must not be combined with --version/--install-dir/--dry-run"
    fi
    [ "$saw_requirements" -eq 0 ] || print_requirements
    if [ "$saw_check_requirements" -eq 1 ]; then
      check_requirements
      exit $?
    fi
    exit 0
  fi

  [ "$version" != "latest" ] || fail "--version latest is ambiguous; omit --version for latest install"
  if [ -n "$version" ]; then
    release_source=pinned
  else
    release_source=latest
  fi
  INSTALL_DIR=$(resolve_install_dir "$install_dir_raw")
  [ -n "$INSTALL_DIR" ] || fail "install directory must not be empty"
  # The install path is a printed plan field (issue #59), and a control
  # character in it would forge plan lines or reach the terminal as an escape
  # sequence. Every Release-controlled field is already scrubbed by
  # is_valid_git_tag / validate_archive_asset_name; this is the same rule for
  # the one field an argument controls. A bracket expression, not grep, because
  # this runs before the dependency gate.
  case "$INSTALL_DIR" in
    *[[:cntrl:]]*) fail "install directory must not contain control characters" ;;
  esac
  validate_binary_path_in_archive "$BINARY_PATH_IN_ARCHIVE"
  if [ "$saw_dry_run" -eq 1 ]; then
    check_plan_dependencies
  else
    check_runtime_dependencies
  fi

  resolve_install_plan "$version"

  if [ "$saw_dry_run" -eq 1 ]; then
    print_install_plan
    validate_install_plan
    exit 0
  fi

  execute_install_plan
}

`;
}

/**
 * `usage()` documents the CLI surface: option descriptions and local
 * execution examples. It deliberately does not document a remote curl
 * install command — that lives in the `installerer` generator CLI's own
 * `--help` and the Web UI instead (issue #110), both built from the same
 * `buildInstallCommandExamples` core helper this module's local examples
 * also come from (`localInstallCommandExamples`), so a generated
 * `install.sh` stays focused on how to run the script you already have in
 * hand.
 *
 * The `$0`-bearing lines are intentionally double-quoted so the shell
 * expands `$0` to the real invocation name at runtime; every other line is a
 * static example and is single-quoted via `shellLiteral` so literal example
 * text like `$HOME/bin` is never expanded by the running shell.
 */
export function renderUsage(): string {
  const localCommands = localInstallCommandExamples();

  const staticLines = [
    "",
    "options:",
    "  --version <version>     Install a specific release tag instead of latest.",
    "  --install-dir <dir>     Install into <dir> instead of the default install directory.",
    "  --dry-run               Print the install plan and exit without installing anything.",
    "  --requirements          Print the runtime requirements for this installer.",
    "  --check-requirements    Check whether runtime requirements are satisfied.",
    "  --help                  Show this help message.",
    "",
    "local execution examples:",
    ...localCommands.valid.map((command) => `  ${command}`),
  ];
  const staticBody = staticLines.map((line) => `  printf '%s\\n' ${shellLiteral(line)}`).join("\n");

  return `usage() {
  printf '%s\\n' "usage: $0 [--version <version>] [--install-dir <dir>] [--dry-run]"
  printf '%s\\n' "       $0 --requirements [--check-requirements]"
  printf '%s\\n' "       $0 --check-requirements"
  printf '%s\\n' "       $0 --help"
${staticBody}
}

`;
}

export function renderMainInvocation(): string {
  return `main "$@"
`;
}
