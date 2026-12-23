#!/usr/bin/env bash
# Cut a release of the desktop app: bump the version, commit, and tag.
#
#   packaging/release.sh 0.2.0
#
# Pushing the tag (printed at the end) triggers .github/workflows/desktop-build.yml,
# which builds the macOS + Windows installers from exactly that commit. Nothing is
# pushed here. packaging/publish.sh then copies the built release to the public
# releases repo (danielcagostinho/dj-agent-releases). For a hotfix to a release
# people already have, branch from its tag (git switch -c fix/x desktop-v0.2.0),
# fix, run this there, then merge back.
set -euo pipefail

version="${1:-}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: $0 <major.minor.patch>   e.g. $0 0.2.0" >&2
  exit 1
fi
tag="desktop-v$version"

root="$(git rev-parse --show-toplevel)"
cd "$root"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "working tree isn't clean — commit or stash first" >&2
  exit 1
fi
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  echo "tag $tag already exists" >&2
  exit 1
fi

echo "› tests"
./.venv/bin/pytest -q
echo "› lint"
./.venv/bin/ruff check
echo "› typecheck"
(cd desktop && npx tsc --noEmit -p .)

current="$(node -p "require('./desktop/package.json').version")"
if [[ "$current" != "$version" ]]; then
  echo "› bump desktop/package.json $current → $version"
  (cd desktop && npm version "$version" --no-git-tag-version >/dev/null)
  git add desktop/package.json desktop/package-lock.json
  git commit -m "Release desktop v$version"
else
  echo "› desktop/package.json is already $version — tagging as is"
fi
git tag -a "$tag" -m "Desktop v$version"

branch="$(git branch --show-current)"
echo
echo "Tagged $tag on $branch. To build the installers:"
echo "  git push origin $branch $tag"
echo "then copy it to the public releases repo:"
echo "  packaging/publish.sh $version"
