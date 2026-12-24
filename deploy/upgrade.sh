#!/bin/sh
# Run in the new offline package, even if the deployed checkout predates all four scripts.
set -eu
export LC_ALL=C
umask 022
CDPATH=''
# Compose gives exported values priority over --env-file, including on the backup restart.
unset PLATFORM_IMAGE PLATFORM_USER_IMAGE PLATFORM_DATA_DIR PLATFORM_MANAGED_CONFIG_DIR
COMPOSE_FILE=${COMPOSE_FILE:-deploy/compose.yml}
export COMPOSE_FILE

usage() {
  printf 'usage: deploy/upgrade.sh [--force] <deployment-dir>\n' >&2
  exit 2
}
fail() {
  printf 'upgrade: %s\n' "$*" >&2
  exit 1
}
finish() {
  status=$?
  [ -z "$staging" ] || rm -f "$staging" || :
  if $importing && ! restore_previous; then
    printf 'upgrade: cannot safely restore the Document Server tag\n' >&2
    status=1
  fi
  if ! unpin; then
    printf 'upgrade: retained Document Server reference: %s\n' "$pin" >&2
    status=1
  fi
  if [ "$status" -ne 0 ]; then
    if $attempted && [ -d "$backup" ]; then
      printf 'upgrade: backup retained: %s\n' "$backup" >&2
    else
      printf 'upgrade: backup not created: %s\n' "$backup" >&2
    fi
  fi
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

# Only read records from a verified package or the backup we just made.
image_field() {
  sed -n -e "s/^    {\"role\": \"$1\",.*\"$2\": \"\([^\"]*\)\".*/\1/p" "${3:-$pkg/images.json}"
}
image_id() {
  tag=$(image_field "$1" tag) || fail 'cannot read images.json'
  id=$(docker image inspect --format '{{.Id}}' "$tag" 2> /dev/null) || fail "cannot inspect $1"
  in_package "$1" "$id" || fail "unexpected image ID for $1"
  printf '%s\n' "$id"
}
# A stage 2 pull can identify the multi-platform index while the package carries
# only the amd64 manifest. Never let a load silently replace unrelated local tags.
in_package() {
  [ -n "$2" ] || return 1
  first=$(image_field "$1" manifest) || return 1
  second=$(image_field "$1" config) || return 1
  [ "$2" = "$first" ] || [ "$2" = "$second" ]
}
check_previous() {
  service=$1
  prior_tag=$(docker container inspect --format '{{.Config.Image}}' "$service" 2> /dev/null) ||
    fail "cannot inspect $service"
  prior_id=$(docker container inspect --format '{{.Image}}' "$service" 2> /dev/null) ||
    fail "cannot inspect $service"
  image_matches "$prior_tag" "$prior_id" || fail "image tag has drifted: $service"
}
pin_previous() {
  occupied=$(docker image ls --filter "reference=$1" --format '{{.ID}}' 2> /dev/null) ||
    fail 'cannot check rollback reference'
  [ -z "$occupied" ] || fail "rollback reference already exists: $1"
  image_matches "$ds_tag" "$previous" || fail 'Document Server tag changed'
  pin=$1
  docker image tag "$previous" "$pin" > /dev/null 2>&1 || fail 'cannot retain Document Server'
  image_matches "$pin" "$previous" || fail 'wrong rollback reference'
}
# Also used on import failure or interruption. A third ID is not ours to retag.
restore_previous() {
  observed=$(image_ref "$ds_tag") || return 1
  if [ "$observed" != "$previous" ]; then
    if [ "$observed" != "$server_manifest" ] && [ "$observed" != "$server_config" ]; then
      return 1
    fi
    image_matches "$ds_tag" "$observed" || return 1
    docker image tag "$previous" "$ds_tag" > /dev/null 2>&1 || return 1
    image_matches "$ds_tag" "$previous" || return 1
  fi
  importing=false
}
unpin() {
  if [ -n "$pin" ]; then
    release_pin "$pin" "$previous" || return 1
    pin=''
  fi
}

# Pin the old image for the lifetime of this backup only when its tag will change.
# Re-read the verified archive: an engine may discard the now-untagged package ID.
switch_server() {
  [ "$ds_id" != "$previous" ] || return 0
  name=$(rollback_reference "$previous" "$ds_id") || fail 'cannot name rollback reference'
  pin_previous "$name"
  line=$(printf '%s\n' "$manifest" | grep -E '^[0-9a-f]{64}  images/documentserver\.tar$') ||
    fail 'missing Document Server archive'
  sum=$(sha256sum < "$pkg/images/documentserver.tar") || fail 'cannot read Document Server archive'
  [ "${sum%% *}" = "${line%% *}" ] || fail 'Document Server archive changed'
  image_matches "$ds_tag" "$previous" || fail 'Document Server tag changed'
  importing=true
  (cd "$pkg" && docker load --input images/documentserver.tar) > /dev/null 2>&1 ||
    fail 'cannot load verified Document Server'
  image_matches "$ds_tag" "$ds_id" || fail 'Document Server activation failed'
  importing=false
  printf 'upgrade: keep rollback reference with backup: %s\n' "$pin"
  pin=''
}

compose() {
  docker compose --project-directory . --env-file .env "$@"
}
PROBE='const h = process.env.PLATFORM_HOST;
const host = h === "0.0.0.0" ? "127.0.0.1" : h === "::" ? "[::1]" : h.includes(":") ? "[" + h + "]" : h;
fetch("http://" + host + ":" + process.env.PLATFORM_PORT + "/healthz", { signal: AbortSignal.timeout(2000) })
  .then((r) => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1));'
healthy() {
  i=0
  while [ "$i" -lt 120 ]; do
    if compose exec -T platform node -e "$PROBE" > /dev/null 2>&1; then return 0; fi
    i=$((i + 1))
    sleep 1
  done
  return 1
}

# Keep unrelated records, including literal newlines in quoted values. Never source the
# operator's file. Keep existing assignments in place for later interpolation. Remember
# only the replacement lines in sed's hold space so an absent image can be appended.
update_images() {
  safe_target .env || fail 'unsafe .env'
  staging=$(mktemp ./.upgrade.XXXXXXXX) || fail 'cannot stage .env'
  sed -E '
    /^[[:blank:]]*(export[[:blank:]]+)?[[:alnum:]_.-]+[[:blank:]]*[:=][[:blank:]]*"/ {
      :double
      /^[^"]*"([^"\\]|\\.)*"/!{
        N
        b double
      }
    }
    /^[[:blank:]]*(export[[:blank:]]+)?[[:alnum:]_.-]+[[:blank:]]*[:=][[:blank:]]*'\''/ {
      :single
      /^[^'\'']*'\''([^'\''\\]|\\.)*'\''/!{
        N
        b single
      }
    }
    /^[[:blank:]]*(export[[:blank:]]+)?PLATFORM_IMAGE([[:blank:]]*[:=]|[[:blank:]]*$)/ {
      s/.*/PLATFORM_IMAGE='"$platform"'/
      H
    }
    /^[[:blank:]]*(export[[:blank:]]+)?PLATFORM_USER_IMAGE([[:blank:]]*[:=]|[[:blank:]]*$)/ {
      s/.*/PLATFORM_USER_IMAGE='"$user"'/
      H
    }
    $ {
      x
      /PLATFORM_IMAGE=/! {
        x
        s/$/\
PLATFORM_IMAGE='"$platform"'/
        x
      }
      /PLATFORM_USER_IMAGE=/! {
        x
        s/$/\
PLATFORM_USER_IMAGE='"$user"'/
        x
      }
      x
    }
  ' .env > "$staging" 2> /dev/null || fail 'cannot update .env'
  if [ ! -s .env ]; then
    printf 'PLATFORM_IMAGE=%s\nPLATFORM_USER_IMAGE=%s\n' "$platform" "$user" > "$staging" ||
      fail 'cannot write .env'
  fi
  { chmod 600 "$staging" && mv -f "$staging" ./.env; } || fail 'cannot publish .env'
  staging=''
}

force=false
if [ "$#" -gt 0 ] && [ "$1" = --force ]; then
  force=true
  shift
fi
if [ "$#" -ne 1 ]; then usage; fi
case $1 in -* | '' | *[[:cntrl:]]*) usage ;; esac
# Keep a sentinel after pwd's newline so a link to a name ending in a newline
# cannot redirect command substitution to a different deployment.
pkg=$(pwd -P && printf .) || fail 'cannot resolve package directory'
dest=$(cd "$1" 2> /dev/null && pwd -P && printf .) || fail 'cannot enter deployment directory'
pkg=${pkg%??}
dest=${dest%??}
case $pkg$dest in *[[:cntrl:]]*) fail 'invalid package or deployment path' ;; esac
stamp=$(date -u +%Y%m%dT%H%M%SZ) || fail 'cannot determine backup time'
backup=$dest/backup-$stamp-$$
staging=''
attempted=false
importing=false
pin=''
trap finish EXIT
trap 'exit 1' HUP INT TERM
case $dest/ in "$pkg"/*) fail 'deployment inside package' ;; esac
case $pkg/ in "$dest"/deploy/* | "$dest"/assets/* | "$dest"/docs/* | "$dest"/scripts/*)
  fail 'package inside deployment target' ;;
esac
for required in manifest.sha256 deploy/import.sh deploy/backup.sh deploy/restore.sh \
  deploy/upgrade.sh deploy/rollback.sh deploy/compose.yml .env.example; do
  if [ ! -f "$required" ] || [ -L "$required" ] || [ -L deploy ]; then
    fail "missing or unsafe package file: $required"
  fi
done
manifest=$(cat manifest.sha256) || fail 'cannot read package manifest'
cd "$dest" || fail 'cannot enter deployment directory'
for required in .env deploy/compose.yml; do
  { safe_target "$required" && [ -f "$required" ]; } || fail "missing or unsafe $required"
done
if [ -e "$backup" ] || [ -L "$backup" ]; then fail 'backup location already exists'; fi
# Refuse unsafe destinations before even loading an image. import.sh is the authority
# for the complete manifest grammar, file set, checksums and image metadata.
while IFS= read -r line; do
  path=${line#*  }
  case $path in
    images/platform.tar | images/user.tar | images/documentserver.tar | images.json) continue ;;
    deploy/* | assets/fonts/* | scripts/capacity.mjs | docs/* | .env.example) ;;
    *) fail 'unexpected package path' ;;
  esac
  case /$path/ in *//* | */./* | */../*) fail 'invalid package path' ;; esac
  safe_target "$path" || fail "unsafe destination: $path"
done << EOF
$manifest
EOF
if ! report=$(cd "$pkg" && sh deploy/import.sh --verify-only . 2>&1); then
  printf '%s\n' "$report" | sed -n '/^import: /p' >&2
  fail 'package verification failed'
fi
platform=$(image_field platform tag) || fail 'cannot read platform tag'
user=$(image_field user tag) || fail 'cannot read user tag'
check_previous dsh-team-platform
if [ "$prior_tag" = "$platform" ] && ! in_package platform "$prior_id"; then
  fail 'platform tag collision'
fi
configured=$(docker container inspect --format \
  '{{range .Config.Env}}{{if eq (index (split . "=") 0) "PLATFORM_USER_IMAGE"}}{{.}}{{end}}{{end}}' \
  dsh-team-platform 2> /dev/null) || fail 'cannot inspect user image'
current_user=$(image_ref "${configured#PLATFORM_USER_IMAGE=}") || fail 'cannot inspect user image'
if [ "$configured" = "PLATFORM_USER_IMAGE=$user" ] && ! in_package user "$current_user"; then
  fail 'user image tag collision'
fi
check_previous dsh-team-documentserver
[ "$prior_tag" = "$ds_tag" ] || fail 'unexpected Document Server tag'
previous=$prior_id
server_manifest=$(image_field documentserver manifest) || fail 'cannot read images.json'
server_config=$(image_field documentserver config) || fail 'cannot read images.json'
if [ "$previous" != "$server_manifest" ] && [ "$previous" != "$server_config" ]; then
  pin_previous "dsh-team-rollback:import-$stamp-$$"
fi
importing=true
if ! report=$(cd "$pkg" && sh deploy/import.sh . 2>&1); then
  printf '%s\n' "$report" | sed -n '/^import: /p' >&2
  fail 'import failed'
fi
verified=$(cat "$pkg/manifest.sha256") || fail 'cannot read imported manifest'
[ "$manifest" = "$verified" ] || fail 'package manifest changed during import'
platform_id=$(image_id platform) || fail 'platform import unconfirmed'
user_id=$(image_id user) || fail 'user import unconfirmed'
ds_id=$(image_id documentserver) || fail 'Document Server import unconfirmed'
restore_previous || fail 'cannot restore the previous Document Server tag'
unpin || fail 'cannot remove temporary Document Server reference'

set -- "$backup"
if $force; then set -- --force "$backup"; fi
attempted=true
# Forward the script's busy and interruption messages, never raw Compose diagnostics.
if ! report=$(sh "$pkg/deploy/backup.sh" "$@" 2>&1); then
  printf '%s\n' "$report" | sed -n '/^backup: /p' >&2
  fail 'backup failed'
fi
printf '%s\n' "$report" | sed -n '/^backup: /p' || fail 'cannot report backup'
# A successful health probe alone does not prove Compose restarted the original release.
record=$backup/backup.json
old_platform=$(image_field platform id "$record") || fail 'cannot read backup image'
old_server=$(image_field documentserver id "$record") || fail 'cannot read backup image'
old_user=$(image_field user tag "$record") || fail 'cannot read backup image'
old_user_id=$(image_field user id "$record") || fail 'cannot read backup image'
check_release "$old_platform" "$old_server" "$old_user" "$old_user_id"

while IFS= read -r line; do
  path=${line#*  }
  case $path in images/* | images.json) continue ;; esac
  safe_target "$path" || fail "unsafe destination: $path"
  parent=${path%/*}
  if [ "$path" = .env.example ]; then parent=.; fi
  mkdir -p "$parent" || fail "cannot create $parent"
  staging=$(mktemp "$parent/.upgrade.XXXXXXXX") || fail "cannot stage $path"
  case $path in deploy/*.sh) mode=755 ;; *) mode=644 ;; esac
  cp "$pkg/$path" "$staging" 2> /dev/null || fail "cannot stage $path"
  actual=$(sha256sum < "$staging") || fail "cannot verify $path"
  [ "${actual%% *}" = "${line%%  *}" ] || fail "package file changed: $path"
  { chmod "$mode" "$staging" && mv -f "$staging" "./$path"; } 2> /dev/null ||
    fail "cannot publish $path"
  staging=''
done << EOF
$manifest
EOF
update_images
switch_server
compose up -d > /dev/null 2>&1 || fail 'cannot start services'
healthy || fail 'platform health check failed'
check_release "$platform_id" "$ds_id" "$user" "$user_id"
printf 'upgrade: complete; backup retained: %s\n' "$backup"
