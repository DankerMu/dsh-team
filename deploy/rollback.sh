#!/bin/sh
# Run from the deployment. Rolling back restores data as well as image selection.
set -eu
export LC_ALL=C
umask 077
CDPATH=''
unset PLATFORM_IMAGE PLATFORM_USER_IMAGE

usage() {
  printf 'usage: deploy/rollback.sh <backup-dir>\n' >&2
  exit 2
}
fail() {
  printf 'rollback: %s\n' "$*" >&2
  exit 1
}
finish() {
  status=$?
  [ -z "$staging" ] || rm -f "$staging" || :
  if [ "$status" -ne 0 ]; then printf 'rollback: backup retained: %s\n' "$backup" >&2; fi
  exit "$status"
}
# Check the entire destination chain without following an operator's links.
safe_target() {
  parent=.
  while [ "${1#*/}" != "$1" ]; do
    parent=$parent/${1%%/*}
    if [ -L "$parent" ] || { [ -e "$parent" ] && [ ! -d "$parent" ]; }; then return 1; fi
    set -- "${1#*/}"
  done
  [ ! -L "$parent/$1" ] && { [ ! -e "$parent/$1" ] || [ -f "$parent/$1" ]; }
}

# Query only public image identities; platform environment contains secrets.
running_image() {
  current=$(docker container inspect --format '{{if .State.Running}}{{.Image}}{{end}}' "$1" 2> /dev/null) ||
    fail "cannot inspect $1"
  [ "$current" = "$2" ] || fail "unexpected running image: $1"
}
check_release() {
  running_image dsh-team-platform "$1"
  running_image dsh-team-documentserver-net "$1"
  running_image dsh-team-documentserver "$2"
  setting=$(docker container inspect --format \
    '{{range .Config.Env}}{{if eq (index (split . "=") 0) "PLATFORM_USER_IMAGE"}}{{.}}{{end}}{{end}}' \
    dsh-team-platform 2> /dev/null) || fail 'cannot inspect platform user image'
  [ "$setting" = "PLATFORM_USER_IMAGE=$3" ] || fail 'unexpected platform user image'
  resolved=$(docker image inspect --format '{{.Id}}' "$3" 2> /dev/null) ||
    fail 'cannot inspect user image'
  [ "$resolved" = "$4" ] || fail 'unexpected user image ID'
}

# restore.sh verifies IDs, checksums and the complete backup before writing. Also
# require the old tags to resolve to those IDs BEFORE the first destructive step.
recorded_image() {
  entry=$(sed -n -e "s/^    {\"role\": \"$1\", \"tag\": \"\([a-zA-Z0-9][a-zA-Z0-9_.:@\\/-]*\)\", \"id\": \"\(sha256:[0-9a-f]\{64\}\)\"},\{0,1\}$/\1 \2/p" \
    "$backup/backup.json") || fail 'cannot read backup.json'
  case $entry in '' | *[[:cntrl:]]*) fail "invalid image record: $1" ;; esac
  tag=${entry% *}
  id=${entry##* }
  resolved=$(docker image inspect --format '{{.Id}}' "$tag" 2> /dev/null) ||
    fail "missing image: $1"
  [ "$resolved" = "$id" ] || fail "wrong image ID: $1"
}

# The restore puts the old Compose inputs in place to run its own stop/up commands.
# Only after its data and health checks pass do we publish the final files by rename.
# The shell's open script descriptor survives replacing deploy/rollback.sh itself.
publish() {
  safe_target "$2" || fail 'unsafe rollback target'
  staging=$(mktemp "./${2%/*}/.rollback.XXXXXXXX") || fail 'cannot stage rollback file'
  if [ "$1" = env ]; then
    cat "$backup/$1" > "$staging" || fail 'cannot stage .env'
    chmod 600 "$staging" || fail 'cannot protect .env'
  else
    cp -p "$backup/$1" "$staging" 2> /dev/null || fail "cannot stage $1"
  fi
  actual=$(sha256sum < "$staging") || fail 'cannot verify staged file'
  [ "${actual%% *}" = "$3" ] || fail 'staged file differs from backup'
  mv -f "$staging" "./$2" || fail "cannot publish $2"
  staging=''
}

if [ "$#" -ne 1 ]; then usage; fi
case $1 in -* | '' | *[[:cntrl:]]*) usage ;; esac
# Protect the physical name's trailing bytes from command substitution.
backup=$(cd "$1" 2> /dev/null && pwd -P && printf .) || fail 'cannot enter backup directory'
backup=${backup%??}
case $backup in *[[:cntrl:]]*) fail 'invalid backup path' ;; esac
staging=''
trap finish EXIT
trap 'exit 1' HUP INT TERM
{ safe_target deploy/restore.sh && [ -f deploy/restore.sh ]; } || fail 'missing or unsafe restore script'
for required in backup.json manifest.sha256 env deploy/compose.yml; do
  if [ ! -f "$backup/$required" ] || [ -L "$backup/$required" ]; then
    fail "missing or unsafe backup file: $required"
  fi
done
recorded_image platform
platform_id=$id
recorded_image user
user=$tag
user_id=$id
recorded_image documentserver
ds_id=$id
# Retain the manifest so a later replacement cannot change the publication set.
manifest=$(cat "$backup/manifest.sha256") || fail 'cannot read backup manifest'
if ! report=$(sh deploy/restore.sh "$backup" --confirm 2>&1); then
  printf '%s\n' "$report" | sed -n '/^restore: /p' >&2
  fail 'system restore failed'
fi
check_release "$platform_id" "$ds_id" "$user" "$user_id"
env_sum=''
while IFS= read -r line; do
  path=${line#*  }
  sum=${line%%  *}
  case $path in
    deploy/*) publish "$path" "$path" "$sum" ;;
    env) env_sum=$sum ;;
  esac
done << EOF
$manifest
EOF
[ -n "$env_sum" ] || fail 'missing env in manifest'
publish env ./.env "$env_sum"
printf 'rollback: restored %s\n' "$backup"
