import type { ArchiveFormat } from "../archiveTemplate";
import type { RuntimeDependencyDefinition, RuntimePremiseEntry } from "./model";

/**
 * Commands required by every generated installer, regardless of config.
 * This is the single place these command names are declared — sections of
 * the generated installer and the Web UI hint must import from here instead
 * of re-typing command names.
 */
export const BASE_COMMAND_DEPENDENCIES: RuntimeDependencyDefinition[] = [
  {
    id: "uname",
    label: "uname",
    reason: "Detects the host OS and architecture.",
    stage: "plan",
    check: { type: "command", command: "uname" },
  },
  {
    id: "mktemp",
    label: "mktemp",
    reason: "Creates a private temporary workspace for download and extraction.",
    stage: "latest-tag-resolution",
    check: { type: "command", command: "mktemp" },
  },
  {
    id: "rm",
    label: "rm",
    reason: "Cleans up temporary files.",
    stage: "latest-tag-resolution",
    check: { type: "command", command: "rm" },
  },
  {
    id: "mkdir",
    label: "mkdir",
    reason: "Creates the install directory and the archive extraction directory.",
    stage: "install",
    check: { type: "command", command: "mkdir" },
  },
  {
    id: "cp",
    label: "cp",
    reason: "Copies the extracted binary into the install directory.",
    stage: "install",
    check: { type: "command", command: "cp" },
  },
  {
    id: "mv",
    label: "mv",
    reason: "Installs the binary atomically.",
    stage: "install",
    check: { type: "command", command: "mv" },
  },
  {
    id: "chmod",
    label: "chmod",
    reason: "Makes the installed binary executable.",
    stage: "install",
    check: { type: "command", command: "chmod" },
  },
  {
    id: "curl",
    label: "curl",
    reason: "Downloads release files from GitHub release assets.",
    stage: "latest-tag-resolution",
    check: { type: "command", command: "curl" },
  },
  {
    id: "awk",
    label: "awk",
    reason: "Looks up checksum entries and scans the archive listing.",
    stage: "install",
    check: { type: "command", command: "awk" },
  },
  {
    id: "grep",
    label: "grep",
    reason: "Validates archive filenames and release tags.",
    stage: "plan",
    check: { type: "command", command: "grep" },
  },
  {
    id: "od",
    label: "od",
    reason: "Encodes URL path segments safely.",
    stage: "plan",
    check: { type: "command", command: "od" },
  },
  {
    id: "tr",
    label: "tr",
    reason:
      "Encodes URL path segments, canonicalizes OS names, and normalizes expected checksums to lowercase.",
    stage: "plan",
    check: { type: "command", command: "tr" },
  },
  {
    id: "cut",
    label: "cut",
    reason: "Encodes URL path segments safely.",
    stage: "plan",
    check: { type: "command", command: "cut" },
  },
];

/** `archive.format` -> the single external command it requires at runtime. */
export const ARCHIVE_FORMAT_COMMAND_NAMES: Record<ArchiveFormat, string> = {
  "tar.gz": "tar",
  zip: "unzip",
};

export const ARCHIVE_FORMAT_DEPENDENCIES: Record<ArchiveFormat, RuntimeDependencyDefinition> = {
  "tar.gz": {
    id: "tar",
    label: "tar",
    reason: "Lists and extracts tar.gz archives.",
    stage: "install",
    check: { type: "command", command: ARCHIVE_FORMAT_COMMAND_NAMES["tar.gz"] },
  },
  zip: {
    id: "unzip",
    label: "unzip",
    // The listing uses zipinfo mode (`unzip -Z1`), which Info-ZIP provides and
    // reduced implementations such as BusyBox's applet do not, so the required
    // implementation is named rather than left to `command -v unzip`.
    reason: "Lists and extracts zip archives; listing requires Info-ZIP unzip.",
    stage: "install",
    check: { type: "command", command: ARCHIVE_FORMAT_COMMAND_NAMES.zip },
  },
};

export const CHECKSUM_DEPENDENCY: RuntimeDependencyDefinition = {
  id: "sha256-checksum-command",
  label: "sha256sum or shasum",
  reason: "Verifies SHA-256 checksums.",
  stage: "install",
  check: { type: "any-command", commands: ["sha256sum", "shasum"] },
};

export const SHELL_PREMISE: RuntimePremiseEntry = {
  id: "posix-sh",
  premise: "shell",
  label: "POSIX-compatible sh",
  description: "this installer is executed under a POSIX-compatible sh runtime",
};

export const NETWORK_PREMISES: RuntimePremiseEntry[] = [
  {
    id: "github-release-https",
    premise: "network",
    label: "HTTPS access to GitHub release assets",
    description: "downloads the archive and checksum file from GitHub Releases",
  },
];

export const FILESYSTEM_PREMISES: RuntimePremiseEntry[] = [
  {
    id: "install-dir-writable",
    premise: "filesystem",
    label: "Write permission to the install directory",
    description: "the installer writes the binary into the install directory",
  },
];
