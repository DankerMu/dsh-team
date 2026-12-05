#!/bin/sh
# deploy/install.sh <deployment-dir>, run in an offline package directory: imports the package with
# deploy/import.sh, copies the five path classes its manifest lists into the deployment directory
# (temporary name, then rename) and finally links a 0600 .env written from .env.example with this
# package's two image tags. Contract: openspec/changes/stage-3-agents-offline-capacity/tasks.md 26.3.
set -eu
export LC_ALL=C
umask 022

usage() {
  echo 'usage: deploy/install.sh <deployment-dir>' >&2
  exit 2
}
# printf, never echo (dash's echo expands backslashes).
fail() {
  printf 'install: %s\n' "$*" >&2
  exit 1
}
# tag <role>: that role's images.json tag. import.sh does not expose its tags, so this repeats the
# extraction of value() in deploy/import.sh:38-40 on the same layout, which the import has verified.
tag() {
  sed -n -e "s/^    {\"role\": \"$1\", .* \"tag\": \"\([^\"]*\)\".*/\1/p" images.json
}
# append <key> <value>: "<key>=<value>" unless .env.example has a <key>= line; grep's 2 fails.
append() {
  grep -q -e "^$1=" .env.example && return 0
  [ "$?" -eq 1 ] && printf '%s=%s\n' "$1" "$2"
}
# copy <path>: the package file to the same path below the deployment directory, mode 0755 for
# deploy/*.sh and 0644 otherwise; never renamed into an existing directory or over a link.
copy() {
  target=$dest/$1
  if [ -L "$target" ] || { [ -e "$target" ] && [ ! -f "$target" ]; }; then
    fail "not a regular file: $1"
  fi
  mode=644
  case $1 in deploy/*.sh) mode=755 ;; esac
  tmp=$target.install.$$
  { mkdir -p "${target%/*}" && cp "$1" "$tmp" && chmod "$mode" "$tmp" && mv -f "$tmp" "$target"; } \
    2> /dev/null || fail "cannot write $1"
}

if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then usage; fi
case $1 in -*) usage ;; esac
tmp=''
trap '[ -z "$tmp" ] || rm -f "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
CDPATH=''

if [ ! -f deploy/import.sh ] || [ ! -f manifest.sha256 ]; then
  fail 'run deploy/install.sh from the package directory'
fi
pkg=$(pwd -P) || fail 'cannot resolve the package directory'
dest=$(cd "$1" 2> /dev/null && pwd -P) || fail "cannot enter $1"
case $dest/ in "$pkg"/*) fail 'the deployment directory is inside the package directory' ;; esac
if [ -e "$dest/.env" ] || [ -L "$dest/.env" ]; then fail "$dest/.env exists; use deploy/upgrade.sh"; fi

sh deploy/import.sh . || fail 'import failed; nothing was installed'
platform=$(tag platform) || fail 'cannot read images.json'
user=$(tag user) || fail 'cannot read images.json'

# Every listed path is classified before the first write: images stay in the package.
paths=$(cut -c 67- manifest.sha256) || fail 'cannot read manifest.sha256'
example=false
while IFS= read -r path; do
  case $path in
    images/platform.tar | images/user.tar | images/documentserver.tar | images.json) ;;
    deploy/* | assets/fonts/* | docs/* | scripts/capacity.mjs) ;;
    .env.example) example=true ;;
    *) fail "unexpected package path: $path" ;;
  esac
done << EOF
$paths
EOF
$example || fail 'missing .env.example'

while IFS= read -r path; do
  case $path in images/* | images.json) ;; *) copy "$path" ;; esac
done << EOF
$paths
EOF

# .env last, linked so an existing one is never replaced; the script never prints its content.
env=$dest/.env
tmp=$env.install.$$
(
  umask 077 && {
    sed -e "s/^PLATFORM_IMAGE=.*/PLATFORM_IMAGE=$platform/" \
      -e "s/^PLATFORM_USER_IMAGE=.*/PLATFORM_USER_IMAGE=$user/" .env.example &&
      append PLATFORM_IMAGE "$platform" && append PLATFORM_USER_IMAGE "$user"
  } > "$tmp"
) 2> /dev/null || fail 'cannot write .env'
{ chmod 600 "$tmp" && ln "$tmp" "$env"; } 2> /dev/null || fail 'cannot write .env'
# A .env directory (or link to one) made after the check above receives the link inside it; that
# entry was created by this ln, the same inode as $tmp, so removing it touches nobody else's file.
if [ ! -f "$env" ] || [ -L "$env" ]; then
  rm -f "$env/.env.install.$$" 2> /dev/null || :
  fail 'cannot write .env'
fi
rm -f "$tmp"
printf 'install: installed into %s; complete .env before starting\n' "$dest"
