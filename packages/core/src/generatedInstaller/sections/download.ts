/**
 * The requested URL is progress, not a result, so it goes through `log` to
 * stderr (issue #49). The temporary directory is deliberately not listed after
 * the transfer: a listing is unbounded output that no normal install needs, and
 * the download's own success is already decided by curl's exit status.
 */
export function renderCurlDownload(): string {
  return `curl_download() {
  url=$1
  output_path=$2
  label=$3
  log "installerer: requesting $url"
  curl -fsSL "$url" -o "$output_path" || fail "failed to download $label"
}

`;
}
