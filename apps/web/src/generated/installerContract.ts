// AUTO-GENERATED FILE — DO NOT EDIT.
// Source of truth: docs/guide/installer-contract.md
// Regenerate with: bun run docs:generate

export type InstallerContractSegment =
  | { type: "text"; value: string }
  | { type: "link"; label: string; url: string };

export const INSTALLER_CONTRACT_MARKDOWN =
  '# Installer Contract\n\nThis document defines the minimum contract assumed by `installerer` and by the installer scripts it generates.\n\n`installerer` is a browser-based installer generator. It generates an `install.sh` script for GitHub Release assets. It is not a package manager, release pipeline, signing system, or GitHub API client.\n\nRead this document first. The detailed latest/pinned install semantics live in [the install semantics document](https://github.com/tooppoo/installerer/blob/main/docs/guide/install-semantics.md), and the runtime mechanics of the generated script live in [the generated installer runtime document](https://github.com/tooppoo/installerer/blob/main/docs/guide/generated-installer-runtime.md).\n\n## Scope\n\n`installerer` targets projects that publish installable CLI archives as GitHub Release assets.\n\nThe generated installer assumes that each supported release follows the asset layout described below, keyed on whether `archive.nameTemplate` contains `{version}`.\n\nThe browser app itself:\n\n- does not call the GitHub API\n- does not call a backend\n- does not require authentication or tokens\n- does not fetch Release assets\n- does not fetch, generate, place, or manage any release asset — there is no `VERSION` asset in this contract\n- does not verify checksums at generation time\n\nThe generated installer script performs all runtime work: target detection, release-tag resolution, download, checksum verification, archive extraction, and binary placement.\n\n## Generated Installer Boundary\n\nThe generated installer is a single POSIX `sh` script named `install.sh`.\n\nRunning it without `--version` installs the latest release. Running it with `--version <version>` installs that pinned release tag. `--version latest` is rejected because latest installs are represented by omitting `--version`.\n\nVersion selection belongs to the generated installer\'s runtime interface, not to the generator config. There is no `defaults.version` field.\n\nThe generated installer does not:\n\n- call the GitHub API\n- access non-GitHub-Release URLs\n- perform cosign verification in the MVP\n- verify SBOMs or provenance in the MVP\n- generate a Windows-native installer\n\n## Archive Format Contract\n\nThe generator core supports two archive formats, selectable as `archive.format` in the browser form:\n\n- `tar.gz`\n- `zip`\n\nThe archive format determines an archive-format-specific runtime dependency of the generated installer:\n\n- `archive.format = "tar.gz"` requires `tar` at runtime\n- `archive.format = "zip"` requires `unzip` at runtime\n\nThe `archive.nameTemplate` must end with the suffix matching the selected format (`.tar.gz` or `.zip`).\n\n`archive.osCase` controls how the `{os}` and `{target}` placeholders render the detected OS name:\n\n- `lowercase` (default): `linux`, `darwin`\n- `capitalized`: `Linux`, `Darwin`\n\nThis only changes display casing of the supported `linux`/`darwin` targets; it does not add Windows as a target OS.\n\n`architectureLabels` controls how the `{arch}` and `{target}` placeholders render the detected architecture. It maps each canonical architecture the generated installer detects at runtime (`x86_64`, `aarch64`) to the label embedded in Release asset names, and accepts two forms:\n\n- flat (one mapping shared by every target OS): `{ "x86_64": "amd64", "aarch64": "arm64" }`\n- per OS (one mapping per target OS, for projects whose Linux and macOS assets spell the same architecture differently): `{ "linux": { "x86_64": "x86_64", "aarch64": "aarch64" }, "darwin": { "x86_64": "amd64", "aarch64": "arm64" } }`\n\nMixing OS keys and architecture keys in one object is rejected. In either form, omitted keys fall back to the default label:\n\n- default (when omitted): `x86_64 -> x86_64`, `aarch64 -> aarch64` (the OS-reported architecture name)\n- also selectable in the browser form as presets: `x86_64 -> amd64`, `aarch64 -> arm64` (the Go `GOARCH` convention used by tools such as goreleaser)\n- or any custom label, for example `x86_64 -> x64`, `aarch64 -> arm64-v8a`\n\nThis is independent of runtime architecture detection: the generated installer always canonicalizes `uname -s`/`uname -m` output to `linux`/`darwin` and `x86_64`/`aarch64` first, then looks up the configured label for that OS/architecture pair. Changing `architectureLabels` changes only the asset name spelling, never which hosts the installer recognizes. See [the two-stage target detection description](https://github.com/tooppoo/installerer/blob/main/docs/guide/generated-installer-runtime.md#target-detection-and-architecture-label-resolution) for the resolution this implies.\n\n### Archive format and archive filename template are independent\n\nArchive format and archive filename template shape are independent choices. Either format can be used with or without `{version}` in the template.\n\nChanging the archive format or `{version}` usage does not automatically rewrite the archive filename template. The template must be updated explicitly when its suffix or `{version}` usage no longer matches the selected options.\n\n## Runtime Dependencies\n\nThe generated artifact is a POSIX `sh` script, but it depends on documented external commands.\n\nSee [the runtime dependencies reference](https://github.com/tooppoo/installerer/blob/main/docs/reference/runtime-dependencies.md) for the generated, authoritative list of required commands. It is derived from the same typed dependency definitions the generated installer\'s `--requirements` / `--check-requirements` options use.\n\nIf any required command is missing, the generated installer stops with a clear error.\n\n## Release Asset Layout\n\nLatest install behavior is decided entirely by whether `archive.nameTemplate` contains `{version}` (zero or one occurrences only — two or more is rejected at generation time). There is no separate resolver concept to select.\n\nBelow, `checksums.txt` is a representative example name, not a fixed name. The actual asset name comes from the config: `checksum.fileName`. See [the install semantics document](https://github.com/tooppoo/installerer/blob/main/docs/guide/install-semantics.md) for the full latest/pinned install semantics.\n\n### With `{version}`\n\nUse a template containing `{version}` when latest installs should resolve to an actual release tag.\n\nEach release must provide:\n\n```text\nchecksums.txt\n<archive assets>\n```\n\nThere is no separate version file asset. On a latest install, the generated installer uses the latest release\'s checksum file as a version-resolution index to discover the release tag, then downloads from the resolved tag. See [the `{version}` template semantics](https://github.com/tooppoo/installerer/blob/main/docs/guide/install-semantics.md#archive-templates-with-version) for the resolution algorithm and its validation rules.\n\nEach release\'s asset names must be unique per target under this resolution — if two assets both match one target\'s archive name pattern, the latest install fails as ambiguous.\n\nExample asset layout:\n\n```text\nchecksums.txt\nrellog_v0.1.2_linux_x86_64.tar.gz\nrellog_v0.1.2_darwin_aarch64.tar.gz\n```\n\n### Without `{version}`\n\nUse a versionless template when releases provide versionless archive asset names and latest installs can download directly from GitHub\'s latest release asset URL.\n\nEach release must provide:\n\n```text\nchecksums.txt\n<versionless archive assets>\n```\n\nThe generated installer does not resolve the actual latest release tag for latest installs. It downloads the checksum file and archive asset directly from `/releases/latest/download/<asset>`.\n\nExample asset layout:\n\n```text\nchecksums.txt\nrellog_linux_x86_64.tar.gz\nrellog_darwin_aarch64.tar.gz\n```\n\n## Checksum Contract\n\nThe checksum file is expected to contain SHA-256 digests in this form:\n\n```text\n<sha256>  <filename>\n```\n\nThe filename must exactly match the archive asset filename generated from the config. The generated installer uses exact filename equality for lookup. It does not treat the filename as a regex, glob, or shell pattern.\n\nThe checksum file must contain exactly one row for each archive asset filename. Two or more rows naming the same asset stop the install rather than being resolved by row order, even when their digests are identical. Rows naming any other file are ignored, so a checksum file may list as many other assets as the release publishes. See [the runtime\'s checksum verification](https://github.com/tooppoo/installerer/blob/main/docs/guide/generated-installer-runtime.md#checksum-verification) for the errors this produces.\n\nChecksum verification is mandatory before installation.\n\nChecksum verification detects download corruption and inconsistencies among release assets. It does not prove maintainer identity, release asset authenticity, supply-chain provenance, or immutability of an already-published GitHub Release asset. See [the checksum verification guarantees and limits](https://github.com/tooppoo/installerer/blob/main/docs/guide/install-semantics.md#checksum-contract) for what verification runs against in each install mode.\n\n## Detailed Runtime Behavior\n\nThis document intentionally describes the minimum contract.\n\nLatest/pinned install semantics, the network access boundary, reproducibility, and the guarantees and limits of checksum verification are documented in [the install semantics document](https://github.com/tooppoo/installerer/blob/main/docs/guide/install-semantics.md), including the offline "expected release tag check" the Web UI offers for `{version}` templates.\n\nRuntime mechanics such as argument parsing, URL encoding policy, extraction policy, and binary placement rules are documented in [the generated installer runtime document](https://github.com/tooppoo/installerer/blob/main/docs/guide/generated-installer-runtime.md).\n';

export const INSTALLER_CONTRACT_SEGMENTS: InstallerContractSegment[] = [
  {
    type: "text",
    value:
      "# Installer Contract\n\nThis document defines the minimum contract assumed by `installerer` and by the installer scripts it generates.\n\n`installerer` is a browser-based installer generator. It generates an `install.sh` script for GitHub Release assets. It is not a package manager, release pipeline, signing system, or GitHub API client.\n\nRead this document first. The detailed latest/pinned install semantics live in ",
  },
  {
    type: "link",
    label: "the install semantics document",
    url: "https://github.com/tooppoo/installerer/blob/main/docs/guide/install-semantics.md",
  },
  { type: "text", value: ", and the runtime mechanics of the generated script live in " },
  {
    type: "link",
    label: "the generated installer runtime document",
    url: "https://github.com/tooppoo/installerer/blob/main/docs/guide/generated-installer-runtime.md",
  },
  {
    type: "text",
    value:
      '.\n\n## Scope\n\n`installerer` targets projects that publish installable CLI archives as GitHub Release assets.\n\nThe generated installer assumes that each supported release follows the asset layout described below, keyed on whether `archive.nameTemplate` contains `{version}`.\n\nThe browser app itself:\n\n- does not call the GitHub API\n- does not call a backend\n- does not require authentication or tokens\n- does not fetch Release assets\n- does not fetch, generate, place, or manage any release asset — there is no `VERSION` asset in this contract\n- does not verify checksums at generation time\n\nThe generated installer script performs all runtime work: target detection, release-tag resolution, download, checksum verification, archive extraction, and binary placement.\n\n## Generated Installer Boundary\n\nThe generated installer is a single POSIX `sh` script named `install.sh`.\n\nRunning it without `--version` installs the latest release. Running it with `--version <version>` installs that pinned release tag. `--version latest` is rejected because latest installs are represented by omitting `--version`.\n\nVersion selection belongs to the generated installer\'s runtime interface, not to the generator config. There is no `defaults.version` field.\n\nThe generated installer does not:\n\n- call the GitHub API\n- access non-GitHub-Release URLs\n- perform cosign verification in the MVP\n- verify SBOMs or provenance in the MVP\n- generate a Windows-native installer\n\n## Archive Format Contract\n\nThe generator core supports two archive formats, selectable as `archive.format` in the browser form:\n\n- `tar.gz`\n- `zip`\n\nThe archive format determines an archive-format-specific runtime dependency of the generated installer:\n\n- `archive.format = "tar.gz"` requires `tar` at runtime\n- `archive.format = "zip"` requires `unzip` at runtime\n\nThe `archive.nameTemplate` must end with the suffix matching the selected format (`.tar.gz` or `.zip`).\n\n`archive.osCase` controls how the `{os}` and `{target}` placeholders render the detected OS name:\n\n- `lowercase` (default): `linux`, `darwin`\n- `capitalized`: `Linux`, `Darwin`\n\nThis only changes display casing of the supported `linux`/`darwin` targets; it does not add Windows as a target OS.\n\n`architectureLabels` controls how the `{arch}` and `{target}` placeholders render the detected architecture. It maps each canonical architecture the generated installer detects at runtime (`x86_64`, `aarch64`) to the label embedded in Release asset names, and accepts two forms:\n\n- flat (one mapping shared by every target OS): `{ "x86_64": "amd64", "aarch64": "arm64" }`\n- per OS (one mapping per target OS, for projects whose Linux and macOS assets spell the same architecture differently): `{ "linux": { "x86_64": "x86_64", "aarch64": "aarch64" }, "darwin": { "x86_64": "amd64", "aarch64": "arm64" } }`\n\nMixing OS keys and architecture keys in one object is rejected. In either form, omitted keys fall back to the default label:\n\n- default (when omitted): `x86_64 -> x86_64`, `aarch64 -> aarch64` (the OS-reported architecture name)\n- also selectable in the browser form as presets: `x86_64 -> amd64`, `aarch64 -> arm64` (the Go `GOARCH` convention used by tools such as goreleaser)\n- or any custom label, for example `x86_64 -> x64`, `aarch64 -> arm64-v8a`\n\nThis is independent of runtime architecture detection: the generated installer always canonicalizes `uname -s`/`uname -m` output to `linux`/`darwin` and `x86_64`/`aarch64` first, then looks up the configured label for that OS/architecture pair. Changing `architectureLabels` changes only the asset name spelling, never which hosts the installer recognizes. See ',
  },
  {
    type: "link",
    label: "the two-stage target detection description",
    url: "https://github.com/tooppoo/installerer/blob/main/docs/guide/generated-installer-runtime.md#target-detection-and-architecture-label-resolution",
  },
  {
    type: "text",
    value:
      " for the resolution this implies.\n\n### Archive format and archive filename template are independent\n\nArchive format and archive filename template shape are independent choices. Either format can be used with or without `{version}` in the template.\n\nChanging the archive format or `{version}` usage does not automatically rewrite the archive filename template. The template must be updated explicitly when its suffix or `{version}` usage no longer matches the selected options.\n\n## Runtime Dependencies\n\nThe generated artifact is a POSIX `sh` script, but it depends on documented external commands.\n\nSee ",
  },
  {
    type: "link",
    label: "the runtime dependencies reference",
    url: "https://github.com/tooppoo/installerer/blob/main/docs/reference/runtime-dependencies.md",
  },
  {
    type: "text",
    value:
      " for the generated, authoritative list of required commands. It is derived from the same typed dependency definitions the generated installer's `--requirements` / `--check-requirements` options use.\n\nIf any required command is missing, the generated installer stops with a clear error.\n\n## Release Asset Layout\n\nLatest install behavior is decided entirely by whether `archive.nameTemplate` contains `{version}` (zero or one occurrences only — two or more is rejected at generation time). There is no separate resolver concept to select.\n\nBelow, `checksums.txt` is a representative example name, not a fixed name. The actual asset name comes from the config: `checksum.fileName`. See ",
  },
  {
    type: "link",
    label: "the install semantics document",
    url: "https://github.com/tooppoo/installerer/blob/main/docs/guide/install-semantics.md",
  },
  {
    type: "text",
    value:
      " for the full latest/pinned install semantics.\n\n### With `{version}`\n\nUse a template containing `{version}` when latest installs should resolve to an actual release tag.\n\nEach release must provide:\n\n```text\nchecksums.txt\n<archive assets>\n```\n\nThere is no separate version file asset. On a latest install, the generated installer uses the latest release's checksum file as a version-resolution index to discover the release tag, then downloads from the resolved tag. See ",
  },
  {
    type: "link",
    label: "the `{version}` template semantics",
    url: "https://github.com/tooppoo/installerer/blob/main/docs/guide/install-semantics.md#archive-templates-with-version",
  },
  {
    type: "text",
    value:
      " for the resolution algorithm and its validation rules.\n\nEach release's asset names must be unique per target under this resolution — if two assets both match one target's archive name pattern, the latest install fails as ambiguous.\n\nExample asset layout:\n\n```text\nchecksums.txt\nrellog_v0.1.2_linux_x86_64.tar.gz\nrellog_v0.1.2_darwin_aarch64.tar.gz\n```\n\n### Without `{version}`\n\nUse a versionless template when releases provide versionless archive asset names and latest installs can download directly from GitHub's latest release asset URL.\n\nEach release must provide:\n\n```text\nchecksums.txt\n<versionless archive assets>\n```\n\nThe generated installer does not resolve the actual latest release tag for latest installs. It downloads the checksum file and archive asset directly from `/releases/latest/download/<asset>`.\n\nExample asset layout:\n\n```text\nchecksums.txt\nrellog_linux_x86_64.tar.gz\nrellog_darwin_aarch64.tar.gz\n```\n\n## Checksum Contract\n\nThe checksum file is expected to contain SHA-256 digests in this form:\n\n```text\n<sha256>  <filename>\n```\n\nThe filename must exactly match the archive asset filename generated from the config. The generated installer uses exact filename equality for lookup. It does not treat the filename as a regex, glob, or shell pattern.\n\nThe checksum file must contain exactly one row for each archive asset filename. Two or more rows naming the same asset stop the install rather than being resolved by row order, even when their digests are identical. Rows naming any other file are ignored, so a checksum file may list as many other assets as the release publishes. See ",
  },
  {
    type: "link",
    label: "the runtime's checksum verification",
    url: "https://github.com/tooppoo/installerer/blob/main/docs/guide/generated-installer-runtime.md#checksum-verification",
  },
  {
    type: "text",
    value:
      " for the errors this produces.\n\nChecksum verification is mandatory before installation.\n\nChecksum verification detects download corruption and inconsistencies among release assets. It does not prove maintainer identity, release asset authenticity, supply-chain provenance, or immutability of an already-published GitHub Release asset. See ",
  },
  {
    type: "link",
    label: "the checksum verification guarantees and limits",
    url: "https://github.com/tooppoo/installerer/blob/main/docs/guide/install-semantics.md#checksum-contract",
  },
  {
    type: "text",
    value:
      " for what verification runs against in each install mode.\n\n## Detailed Runtime Behavior\n\nThis document intentionally describes the minimum contract.\n\nLatest/pinned install semantics, the network access boundary, reproducibility, and the guarantees and limits of checksum verification are documented in ",
  },
  {
    type: "link",
    label: "the install semantics document",
    url: "https://github.com/tooppoo/installerer/blob/main/docs/guide/install-semantics.md",
  },
  {
    type: "text",
    value:
      ', including the offline "expected release tag check" the Web UI offers for `{version}` templates.\n\nRuntime mechanics such as argument parsing, URL encoding policy, extraction policy, and binary placement rules are documented in ',
  },
  {
    type: "link",
    label: "the generated installer runtime document",
    url: "https://github.com/tooppoo/installerer/blob/main/docs/guide/generated-installer-runtime.md",
  },
  { type: "text", value: ".\n" },
];
