#!/bin/sh
# Run from the deployment. Rolling back restores data as well as image selection.
set -eu
export LC_ALL=C
umask 077
CDPATH=''
unset PLATFORM_IMAGE PLATFORM_USER_IMAGE PLATFORM_DATA_DIR PLATFORM_MANAGED_CONFIG_DIR
COMPOSE_FILE=${COMPOSE_FILE:-deploy/compose.yml}
export COMPOSE_FILE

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
  [ -z "$override" ] || rm -f "$override" || :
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

# A rollback reference belongs to one verified backup and one exact change of the
# shared Document Server tag. Moving the backup directory leaves that proof valid.
ds_tag=onlyoffice/documentserver:9.4.0
image_ref() {
  docker image inspect --format '{{.Id}}' "$1" 2> /dev/null
}
image_matches() {
  observed_id=$(image_ref "$1") || return 1
  [ -n "$2" ] && [ "$observed_id" = "$2" ]
}
rollback_reference() {
  checksum=$(sha256sum < "$backup/manifest.sha256") || return 1
  receipt=$(printf '%s\n' "$1" "$2" "${checksum%% *}" | sha256sum) || return 1
  printf 'dsh-team-rollback:documentserver-%s\n' "${receipt%% *}"
}
# A secondary tag may be dropped only while the shared tag points to the same image.
release_pin() {
  image_matches "$1" "$2" && image_matches "$ds_tag" "$2" &&
    docker image rm --no-prune "$1" > /dev/null 2>&1
}

# Inspect only identity-mapped, writable binds. Both the effective configuration
# and the actual mounts must match the two paths recorded by backup.sh.
check_directory() {
  effective=$(docker container inspect --format \
    "{{range .Config.Env}}{{if eq (index (split . \"=\") 0) \"$1\"}}{{.}}{{end}}{{end}}" \
    dsh-team-platform 2> /dev/null) || fail "cannot inspect $1"
  if [ -z "$2" ] || [ "$effective" != "$1=$2" ] ||
    ! printf '%s\n' "$binds" | grep -q -x -F -e "$2"; then
    fail "unexpected $1 or bind mount"
  fi
}
check_storage() {
  binds=$(docker container inspect --format \
    '{{range .Mounts}}{{if and (eq .Type "bind") .RW (eq .Source .Destination)}}{{println .Destination}}{{end}}{{end}}' \
    dsh-team-platform 2> /dev/null) || fail 'cannot inspect platform mounts'
  data=$(sed -n 's/^  "dataDir": "\([^"]*\)",.*/\1/p' "$backup/backup.json") ||
    fail 'cannot read data directory'
  managed=$(sed -n 's/^  "managedConfigDir": "\([^"]*\)",.*/\1/p' "$backup/backup.json") ||
    fail 'cannot read managed directory'
  check_directory PLATFORM_DATA_DIR "$data"
  check_directory PLATFORM_MANAGED_CONFIG_DIR "$managed"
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
  check_storage
}

# restore.sh verifies IDs, checksums and the complete backup before writing. Also
# require the old tags to resolve to those IDs BEFORE the first destructive step.
recorded_image() {
  entry=$(sed -n -e "s/^    {\"role\": \"$1\", \"tag\": \"\([a-zA-Z0-9][a-zA-Z0-9_.:@\\/-]*\)\", \"id\": \"\(sha256:[0-9a-f]\{64\}\)\"},\{0,1\}$/\1 \2/p" \
    "$backup/backup.json") || fail 'cannot read backup.json'
  case $entry in '' | *[[:cntrl:]]*) fail "invalid image record: $1" ;; esac
  tag=${entry% *}
  id=${entry##* }
  resolved=$(image_ref "$tag") || fail "missing image: $1"
  if [ "$resolved" != "$id" ]; then
    if [ "$1" != documentserver ] || [ "$tag" != "$ds_tag" ]; then
      fail "wrong image ID: $1"
    fi
    pin=$(rollback_reference "$id" "$resolved") || fail 'cannot identify rollback reference'
    image_matches "$pin" "$id" || fail 'Document Server tag has drifted'
    replaced=$resolved
  fi
}

# Use the old image without changing any host tags before restore.sh has completed
# its preflight. Keep the operator's project selection and append one private file.
restore_system() {
  files=$COMPOSE_FILE
  if [ -n "$pin" ]; then
    override=$(mktemp) || fail 'cannot prepare Document Server override'
    separator=${COMPOSE_PATH_SEPARATOR:-:}
    case $override in *"$separator"*) fail 'invalid override path' ;; esac
    printf 'services:\n  documentserver:\n    image: %s\n' "$pin" > "$override" ||
      fail 'cannot prepare Document Server override'
    files=$files$separator$override
  fi
  if ! report=$(COMPOSE_FILE="$files" sh deploy/restore.sh "$backup" --confirm 2>&1); then
    printf '%s\n' "$report" | sed -n '/^restore: /p' >&2
    fail 'system restore failed'
  fi
  check_release "$platform_id" "$ds_id" "$user" "$user_id"
  [ -n "$pin" ] || return 0
  if ! image_matches "$pin" "$ds_id" || ! image_matches "$ds_tag" "$replaced"; then
    fail 'Document Server reference changed during restore'
  fi
  docker image tag "$ds_id" "$ds_tag" > /dev/null 2>&1 || fail 'cannot restore Document Server tag'
  release_pin "$pin" "$ds_id" || fail "cannot release rollback reference: $pin"
  # The temporary alias must not become the image name in the next backup.
  docker compose --project-directory . --env-file .env up -d --wait --no-deps documentserver \
    > /dev/null 2>&1 || fail 'cannot start Document Server under its restored tag'
  check_release "$platform_id" "$ds_id" "$user" "$user_id"
  name=$(docker container inspect --format '{{.Config.Image}}' dsh-team-documentserver 2> /dev/null) ||
    fail 'cannot inspect restored Document Server tag'
  [ "$name" = "$ds_tag" ] || fail 'unexpected restored Document Server tag'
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
override=''
pin=''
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
restore_system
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
