#!/usr/bin/env bash
# Copy a built release to the public releases repo, where testers download it
# and installed copies look for updates (this code repo can be private).
#
#   packaging/publish.sh 0.7.2
#
# Run after pushing the tag: it waits for .github/workflows/desktop-build.yml to
# finish, then copies that run's release (installers + SHA256SUMS.txt) to
# danielcagostinho/dj-agent-releases as its latest release. Uses your own gh login.
set -euo pipefail

version="${1:-}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: $0 <major.minor.patch>   e.g. $0 0.7.2" >&2
  exit 1
fi
tag="desktop-v$version"
public="danielcagostinho/dj-agent-releases"

root="$(git rev-parse --show-toplevel)"
cd "$root"

echo "› waiting for the $tag build"
run=""
for _ in $(seq 1 30); do
  run="$(gh run list --workflow desktop-build.yml --branch "$tag" --limit 1 --json databaseId -q '.[0].databaseId' || true)"
  [[ -n "$run" ]] && break
  sleep 10
done
if [[ -z "$run" ]]; then
  echo "no build found for $tag — did you push the tag?" >&2
  exit 1
fi
gh run watch "$run" --exit-status --interval 30 >/dev/null

if [[ "$(gh release view "$tag" --repo "$public" --json isDraft -q .isDraft 2>/dev/null)" == "false" ]]; then
  echo "$public already has $tag" >&2
  exit 1
fi

dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
echo "› copying $tag to $public"
gh release download "$tag" --dir "$dir"
(cd "$dir" && shasum -a 256 -c SHA256SUMS.txt)
# As a draft first, each file uploaded with retries (big installers over a
# flaky connection time out), then published: a failed upload leaves the draft
# to finish by running this again.
if ! gh release view "$tag" --repo "$public" >/dev/null 2>&1; then
  gh release create "$tag" --repo "$public" --draft \
    --title "${tag#desktop-}" \
    --notes "Unsigned tester build. See the README for install steps. Verify downloads against SHA256SUMS.txt." \
    >/dev/null
fi
for f in "$dir"/*; do
  for try in 1 2 3 4 5; do
    if gh release upload "$tag" "$f" --repo "$public" --clobber; then break; fi
    if [[ $try == 5 ]]; then
      echo "couldn't upload $(basename "$f"): run this again to finish" >&2
      exit 1
    fi
    sleep 10
  done
done
gh release edit "$tag" --repo "$public" --draft=false --latest >/dev/null
echo
echo "Published: https://github.com/$public/releases/tag/$tag"
