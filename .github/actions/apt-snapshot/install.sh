#!/usr/bin/env bash
# Installs the archives in ~/apt-snapshot with every apt source switched off. apt resolves the set
# as a whole before it changes anything, so a set that does not fit this image, or fits only by
# removing packages, installs nothing.
set -euo pipefail
shopt -s nullglob

declare -A installed=()
while read -r status package version; do
  if [ "$status" = installed ]; then installed[$package]=$version; fi
done < <(dpkg-query --show --showformat='${db:Status-Status} ${Package} ${Version}\n')

# A newer image can already hold a later version than the snapshot, and apt refuses a set with a
# downgrade in it. apt names archives <package>_<version>_<architecture>.deb, with %3a for a colon.
archives=()
for archive in "$HOME"/apt-snapshot/*.deb; do
  name=${archive##*/}
  package=${name%%_*}
  version=${name#*_}
  version=${version%_*}
  version=${version//%3a/:}
  if [ -z "${installed[$package]:-}" ] || dpkg --compare-versions "${installed[$package]}" lt "$version"; then
    archives+=("$archive")
  fi
done

if [ "${#archives[@]}" -eq 0 ]; then
  echo "No package archives to install."
  exit 0
fi
if sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends --no-remove \
  -o Dir::Etc::SourceList=/dev/null -o Dir::Etc::SourceParts=/dev/null "${archives[@]}"; then
  echo "Installed ${#archives[@]} package archives without a mirror."
else
  echo "::warning::The saved package archives did not install; the job falls back to the Ubuntu mirror."
fi
