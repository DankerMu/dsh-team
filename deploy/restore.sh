#!/bin/sh
# deploy/restore.sh <backup-dir> --confirm, run in the deployment directory: every check before the
# first write, then .env and deploy/, the employee volumes, both directories and the Document
# Server volumes, each verified by content digest. Contract and order:
# openspec/changes/stage-3-agents-offline-capacity/tasks.md group 32 (design decision 14).
set -eu
export LC_ALL=C
umask 077

usage() {
  echo 'usage: deploy/restore.sh <backup-dir> --confirm' >&2
  exit 2
}
# printf, never echo (dash's echo expands backslashes).
fail() {
  printf 'restore: %s\n' "$*" >&2
  exit 1
}
# Compose's own COMPOSE_FILE and COMPOSE_PROJECT_NAME select override files and the project.
COMPOSE_FILE=${COMPOSE_FILE:-deploy/compose.yml}
export COMPOSE_FILE
compose() {
  docker compose --project-directory . --env-file .env "$@"
}
# plain <value>: no '"', backslash or control byte; backup.json carries values unescaped.
plain() {
  case $1 in *[\"\\]* | *[[:cntrl:]]*) return 1 ;; esac
}
# canonical <path>: plain, absolute, not /, no trailing /, no //, no . or .. component.
canonical() {
  plain "$1" || return 1
  case $1 in '' | / | */ | *//* | */./* | */. | */../* | */..) return 1 ;; /*) return 0 ;; esac
  return 1
}
hex() {
  case $1 in '' | *[!0-9a-f]*) return 1 ;; esac
  [ "${#1}" -eq "$2" ]
}
# The same text in deploy/backup.sh (the scripts stand alone; a test compares the two copies).
# Run by bash in the platform image with the source or target at /dsh-team-volume; $1 is the mode,
# $2 a root entry to leave out. archive: a pax stream on stdout, its sha256 as the last stderr line.
# digest: type, mode, owner, path, mtime (ns) and link target of every entry but sockets, plus the
# sha256 of each regular file, sorted by path, hashed. restore: empty the target, unpack stdin.
# shellcheck disable=SC2016 # bash code for the helper container, expanded there
HELPER='set -euo pipefail
export LC_ALL=C
cd /dsh-team-volume
skip=()
prune=()
if [ -n "$2" ]; then
  skip=(--anchored "--exclude=./$2")
  prune=(-path "./$2" -prune -o)
fi
case $1 in
  archive)
    { tar --format=pax --numeric-owner "${skip[@]}" -cf - . | tee /dev/fd/3 | sha256sum >&2; } 3>&1 ;;
  digest)
    {
      find . "${prune[@]}" ! -type s -printf "%p\t%y %#m %U %G %T@ %l\0" | sort -z
      find . "${prune[@]}" -type f -print0 | sort -z | xargs -0 -r sha256sum --
    } | sha256sum ;;
  restore)
    find . -mindepth 1 -delete
    tar --numeric-owner --same-owner -xpf - ;;
  *) exit 2 ;;
esac'
# helper <mode> <mount> [<skip>]: the next one-shot helper of the recorded platform image.
n=0
helper() {
  docker run --rm -i --name "dsh-team-backup-$$-$n" --network none --user 0 --mount "$2" \
    --entrypoint bash "$image" -c "$HELPER" helper "$1" "${3:-}"
}
# Asks the platform for /healthz from inside its container once a second, at most 120 times.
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
refuse() {
  printf 'restore: %s\n' "$*" >> "$tmp/reasons"
}
platform_id=''
# halted <name>: after a stop the fixed-name container is absent or not running. One still running
# belongs to another compose project, which this directory's `compose stop` cannot reach.
halted() {
  if running=$(docker container inspect --format '{{.State.Running}}' "$1" 2> /dev/null); then
    if [ "$running" != false ]; then
      fail "$1 is still running after the stop: the compose project of this directory does not own it"
    fi
    if [ "$1" = dsh-team-platform ]; then
      # A foreign, already stopped platform also passes the running check. Bind the
      # Compose service to the fixed name before stopping or removing any employee.
      reason='cannot verify the stopped platform'
      platform_id=$(compose ps --all --quiet platform 2> /dev/null) || fail "$reason"
      hex "$platform_id" 64 || fail "$reason"
      # shellcheck disable=SC2016 # Go template, expanded by Docker
      attached=$(docker container inspect --format \
        '{{println .Id .Name .State.Running .HostConfig.NetworkMode}}{{range $n, $e := .NetworkSettings.Networks}}{{println $n $e.NetworkID}}{{end}}' \
        "$platform_id" 2> /dev/null) || fail "$reason"
      case $attached in "$platform_id /dsh-team-platform false "*) ;; *) fail "$reason" ;; esac
    fi
    return 0
  fi
  all=$(docker ps -a --format '{{.Names}}' 2> /dev/null) || fail "cannot inspect $1"
  if printf '%s\n' "$all" | grep -q -x -F -e "$1"; then fail "cannot inspect $1"; fi
}

# Docker Desktop can strand the published port when startup reconciliation drops a bridge
# present at container start. Remove only this stopped platform's employee attachments now.
# The scripts run independently, so an integration test checks both copies byte for byte.
detach_employee_networks() (
  [ -n "$platform_id" ] || return 0
  mode=$1
  set --
  reason='cannot verify the stopped platform'
  # Validate all attachments before the first disconnect. Stopped containers may retain
  # the attachment by name alone. Always bind the mutation to the exact inspected IDs.
  {
    IFS=' ' read -r _ _ _ primary || fail "$reason"
    [ -n "$primary" ] || fail "$reason"
    while IFS=' ' read -r net expected; do
      case $net in "$primary") continue ;; dsh-team-net-*) ;; *) continue ;; esac
      user=${net#dsh-team-net-}
      invalid="invalid employee network: $net"
      case $user in *[!a-z0-9]*) fail "$invalid" ;; esac
      [ "${#user}" -eq 12 ] || fail "$invalid"
      bridge=$(docker network inspect --format \
        '{{.Id}} {{.Name}} {{.Driver}} {{.Internal}} {{.EnableIPv6}} {{len .IPAM.Config}} {{range .IPAM.Config}}{{.Subnet}} {{end}}{{printf "%q" (index .Labels "dsh-team.user")}}{{if index .Labels "com.docker.compose.network"}} compose{{end}}{{range .Containers}}{{if ne .Name "dsh-team-documentserver-net"}} {{.Name}}{{end}}{{end}}' \
        "$net" < /dev/null 2> /dev/null) || fail "cannot inspect $net"
      id=${bridge%% *}
      hex "$id" 64 || fail "$invalid"
      [ -z "$expected" ] || [ "$id" = "$expected" ] || fail "$invalid"
      [ "$id" != "$primary" ] || continue
      prefix="$id $net bridge false false 1 "
      subnet=${bridge#"$prefix"}
      subnet=${subnet%% *}
      case $subnet in *.*.*.*/28) ;; *) fail "$invalid" ;; esac
      safe="$prefix$subnet \"$user\""
      # A failed stop can leave a live employee. Keep that attachment for the survivor.
      if [ "$mode" = partial ] && [ "$bridge" = "$safe dsh-team-u-$user" ]; then continue; fi
      [ "$bridge" = "$safe" ] || fail "$invalid"
      set -- "$@" "$net" "$id"
    done
  } << EOF
$attached
EOF
  while [ "$#" -gt 0 ]; do
    running=$(docker container inspect --format '{{.Name}} {{.State.Running}}' "$platform_id" 2> /dev/null) ||
      fail "$reason"
    [ "$running" = '/dsh-team-platform false' ] || fail "$reason"
    docker network disconnect "$2" "$platform_id" > /dev/null 2>&1 || fail "cannot disconnect $1"
    shift 2
  done
)

# inside <dir>: the backup directory lies in <dir> as recorded or, when <dir> exists, as resolved
# (the backup directory is already resolved; a link in <dir>'s path would hide it otherwise). A
# <dir> that is not itself a link is resolved through its parent, which needs search permission
# on the parent chain only: the platform's 0700 directories need not be enterable by the operator.
inside() {
  case $backup/ in "$1"/*) return 0 ;; esac
  if [ -L "$1" ]; then
    real=$(CDPATH='' cd "$1" 2> /dev/null && pwd -P) || real=''
  elif [ -e "$1" ]; then
    up=${1%/*}
    real=$(CDPATH='' cd "${up:-/}" 2> /dev/null && pwd -P) && real=${real%/}/${1##*/} || real=''
  else
    return 1
  fi
  if [ -z "$real" ]; then
    refuse "cannot resolve $1"
    return 1
  fi
  case $backup/ in "$real"/*) return 0 ;; esac
  return 1
}

if [ "$#" -ne 2 ] || [ "$2" != --confirm ]; then usage; fi
case $1 in -* | '') usage ;; esac
if [ ! -f .env ] || [ ! -f deploy/compose.yml ]; then
  fail 'run deploy/restore.sh in the deployment directory'
fi
deployment=$(pwd -P) || fail 'cannot resolve the deployment directory'
backup=$(CDPATH='' cd "$1" 2> /dev/null && pwd -P) || fail "cannot enter $1"
tmp=$(mktemp -d) || fail 'cannot create a temporary directory'
step=''
staging=''
# Once writing has started a failure leaves the restore unfinished; each step empties and writes
# again, so the same command repeats it.
finish() {
  status=$?
  [ -z "$staging" ] || rm -f "$staging" || :
  rm -rf "$tmp" || :
  if [ "$status" -ne 0 ] && [ -n "$step" ]; then
    printf 'restore: stopped at %s; the restore is unfinished, fix the cause and run the same command again\n' "$step" >&2
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
: > "$tmp/reasons"

# The file set: exactly the manifest's paths plus the manifest, regular files only, digests equal.
nl='
'
find "$backup" -name "*$nl*" -print > "$tmp/newline" 2> /dev/null || fail 'cannot list the backup'
[ ! -s "$tmp/newline" ] || fail 'a file name in the backup contains a newline'
(cd "$backup" && find . ! -type d ! -type f -print) > "$tmp/other" 2> /dev/null ||
  fail 'cannot list the backup'
# Such a name has passed no grammar check: drop control bytes and backslashes before printing it.
tr -d '\000-\011\013-\037\134\177' < "$tmp/other" > "$tmp/shown" || fail 'cannot list the backup'
while IFS= read -r path; do refuse "not a regular file: ${path#./}"; done < "$tmp/shown"
(cd "$backup" && find . -type f ! -path ./manifest.sha256 -print) > "$tmp/found" 2> /dev/null ||
  fail 'cannot list the backup'
sed -e 's|^\./||' "$tmp/found" | sort > "$tmp/files" || fail 'cannot list the backup'
: > "$tmp/listed"
manifest=$backup/manifest.sha256
# none <grep arguments>: no line matches. grep's 2, like any other tool error, fails closed.
none() {
  rc=0
  grep "$@" > /dev/null || rc=$?
  [ "$rc" -le 1 ] || fail 'cannot read manifest.sha256'
  [ "$rc" -eq 1 ]
}
if [ ! -f "$manifest" ]; then
  refuse 'missing manifest.sha256'
elif ! none -v -x -E '[0-9a-f]{64}  [^/[:cntrl:]\][^[:cntrl:]\]*' "$manifest" ||
  ! none -E '(^[0-9a-f]{64}  |/)\.\.?(/|$)|//|/$' "$manifest" || [ -n "$(tail -c 1 "$manifest")" ]; then
  refuse 'manifest.sha256: malformed line'
else
  cut -c 67- "$manifest" | sort > "$tmp/listed" || fail 'cannot read manifest.sha256'
  [ -z "$(uniq -d "$tmp/listed")" ] || refuse 'manifest.sha256: duplicate path'
  comm -23 "$tmp/listed" "$tmp/files" > "$tmp/missing" || fail 'cannot read manifest.sha256'
  comm -13 "$tmp/listed" "$tmp/files" > "$tmp/unlisted" || fail 'cannot read manifest.sha256'
  while IFS= read -r path; do refuse "missing $path"; done < "$tmp/missing"
  while IFS= read -r path; do refuse "unlisted $path"; done < "$tmp/unlisted"
  while IFS= read -r line; do
    path=${line#*  }
    if [ -f "$backup/$path" ]; then
      sum=$(sha256sum < "$backup/$path") || fail "cannot read $path"
      [ "${sum%% *}" = "${line%%  *}" ] || refuse "digest mismatch: $path"
    fi
  done < "$manifest"
fi
listed() {
  grep -q -x -F -e "$1" "$tmp/listed" || refuse "missing $1"
}

# backup.json: only lines of the fixed layout are read; the layout rebuilt from them must equal it.
json=$backup/backup.json
q='"[^"]*"'
d='"[0-9a-f]\{64\}"'
# lines <pattern>: the lines of that shape, without the separating comma.
lines() {
  sed -n -e "s/^\\(    $1\\),\\{0,1\\}\$/\\1/p" "$json"
}
# key <key> <line>: that key's string value on the line.
key() {
  printf '%s\n' "$2" | sed -n -e "s/.*\"$1\": \"\\([^\"]*\\)\".*/\\1/p"
}
array() {
  if [ -z "$2" ]; then
    printf '  "%s": []%s\n' "$1" "${3:-}"
  else
    printf '  "%s": [\n' "$1"
    printf '%s\n' "$2" | sed -e '$!s/$/,/'
    printf '  ]%s\n' "${3:-}"
  fi
}
layout=false
if [ -f "$json" ]; then
  time=$(sed -n -e 's/^  "time": "\([0-9]\{4\}-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z\)",$/\1/p' "$json")
  platform=$(lines "{\"role\": \"platform\", \"tag\": $q, \"id\": \"sha256:[0-9a-f]\\{64\\}\"}")
  userimage=$(lines "{\"role\": \"user\", \"tag\": $q, \"id\": \"sha256:[0-9a-f]\\{64\\}\"}")
  ds=$(lines "{\"role\": \"documentserver\", \"tag\": $q, \"id\": \"sha256:[0-9a-f]\\{64\\}\"}")
  dataline=$(sed -n -e "/^  \"dataDir\": $q, \"dataDigest\": $d,\$/p" "$json")
  managedline=$(sed -n -e "/^  \"managedConfigDir\": $q, \"managedConfigDigest\": $d,\$/p" "$json")
  volumes=$(lines "{\"name\": $q, \"user\": $q, \"archive\": $q, \"digest\": $d}")
  mountlist=$(lines "{\"mount\": $q, \"archive\": \"documentserver-[1-9][0-9]*\\.tar\", \"digest\": $d}")
  interrupted=$(lines "{\\(\"user\": $q, \\)\\{0,1\\}\"reason\": $q}")
  {
    printf '{\n  "time": "%s",\n' "$time"
    array images "$platform$nl$userimage$nl$ds" ,
    printf '%s\n' "$dataline" "$managedline"
    array volumes "$volumes" ,
    array documentServerVolumes "$mountlist" ,
    array interrupted "$interrupted"
    printf '}\n'
  } > "$tmp/layout" || fail 'cannot read backup.json'
  # One line each; a repeated line would rebuild into the same text.
  single=true
  for line in "$time" "$platform" "$userimage" "$ds" "$dataline" "$managedline"; do
    case $line in '' | *"$nl"*) single=false ;; esac
  done
  if $single && cmp -s "$tmp/layout" "$json"; then
    layout=true
  else
    refuse 'backup.json does not match the layout'
  fi
elif ! grep -q -x -F backup.json "$tmp/listed"; then
  refuse 'missing backup.json'
fi

if $layout; then
  image=$(key id "$platform")
  data=$(key dataDir "$dataline")
  data_digest=$(key dataDigest "$dataline")
  managed=$(key managedConfigDir "$managedline")
  managed_digest=$(key managedConfigDigest "$managedline")
  canonical "$data" || refuse 'backup.json: dataDir is not a canonical absolute path'
  canonical "$managed" || refuse 'backup.json: managedConfigDir is not a canonical absolute path'
  case $backup/ in "$deployment"/deploy/*) inside=true ;; *) inside=false ;; esac
  if $inside || inside "$data" || inside "$managed"; then
    refuse "the backup directory is inside $data, $managed or deploy/"
  fi
  if [ -s "$tmp/listed" ]; then
    for file in env platform-data.tar managed-config.tar; do listed "$file"; done
  fi
  for line in "$platform" "$userimage" "$ds"; do
    docker image inspect --format '{{.Id}}' "$(key id "$line")" > /dev/null 2>&1 ||
      refuse "missing image: $(key tag "$line") $(key id "$line")"
  done
  present=$(docker volume ls --format '{{.Name}}' 2> /dev/null) || fail 'cannot list the volumes'
  present=$(printf '%s\n' "$present" | sed -n -e '/^dsh-team-home-/p' -e '/^dsh-team-work-/p') ||
    fail 'cannot list the volumes'
  # Recorded employee volumes as "<name> <user> <archive> <digest>" lines.
  records=''
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    name=$(key name "$line")
    user=$(key user "$line")
    id=${name#dsh-team-????-}
    case $name in dsh-team-home-* | dsh-team-work-*) ok=true ;; *) ok=false ;; esac
    case $id in *[!a-z0-9]*) ok=false ;; esac
    if ! $ok || [ "${#id}" -ne 12 ] || [ "$user" != "$id" ] ||
      [ "$(key archive "$line")" != "volume-$name.tar" ]; then
      refuse "backup.json: invalid employee volume $name"
      continue
    fi
    records="$records$name $user volume-$name.tar $(key digest "$line")$nl"
    [ ! -s "$tmp/listed" ] || listed "volume-$name.tar"
    if printf '%s\n' "$present" | grep -q -x -F -e "$name"; then
      label=$(docker volume inspect --format '{{index .Labels "dsh-team.user"}}' "$name" 2> /dev/null) ||
        fail "cannot inspect $name"
      [ "$label" = "$user" ] || refuse "label mismatch: $name"
    fi
  done << EOF
$volumes
EOF
  # Host names may contain dots. Compare the complete first field as literal text.
  printf '%s' "$records" | cut -d ' ' -f 1 > "$tmp/recorded" || fail 'cannot list recorded volumes'
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    grep -q -x -F -e "$name" "$tmp/recorded" || refuse "unlisted volume: $name"
  done << EOF
$present
EOF
  # shellcheck disable=SC2016 # a Go template for docker, not a shell expansion
  declared=$(docker image inspect --format '{{range $path, $v := .Config.Volumes}}{{println $path}}{{end}}' \
    "$(key id "$ds")" 2> /dev/null) || declared=''
  # Recorded Document Server volumes as "<archive> <digest> <mount>" lines, numbered from 1.
  mounts=''
  k=0
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    k=$((k + 1))
    mount=$(key mount "$line")
    archive=$(key archive "$line")
    canonical "$mount" || refuse "backup.json: invalid Document Server mount $mount"
    [ "$archive" = "documentserver-$k.tar" ] || refuse "backup.json: unexpected $archive"
    [ ! -s "$tmp/listed" ] || listed "$archive"
    printf '%s\n' "$declared" | grep -q -x -F -e "$mount" ||
      refuse "Document Server mount not declared by $(key tag "$ds"): $mount"
    mounts="$mounts$archive $(key digest "$line") $mount$nl"
  done << EOF
$mountlist
EOF
fi

# Check each destination from the deployment root down. An existing parent link would
# redirect mkdir, the temporary copy and the rename outside the deployment directory.
safe_target() {
  parent=.
  while [ "${1#*/}" != "$1" ]; do
    parent=$parent/${1%%/*}
    if [ -L "$parent" ] || { [ -e "$parent" ] && [ ! -d "$parent" ]; }; then return 1; fi
    set -- "${1#*/}"
  done
  [ ! -L "$parent/$1" ] && { [ ! -e "$parent/$1" ] || [ -f "$parent/$1" ]; }
}
while IFS= read -r path; do
  case $path in deploy/*) safe_target "$path" || refuse "unsafe deployment target: $path" ;; esac
done < "$tmp/listed"
safe_target .env || refuse 'unsafe deployment target: .env'
if [ -s "$tmp/reasons" ]; then
  cat "$tmp/reasons" >&2
  exit 1
fi

# put <backup file> <target>: written under a temporary name, then renamed; mode kept.
put() {
  safe_target "$2" || fail "unsafe deployment target: $2"
  mkdir -p "${2%/*}" 2> /dev/null || fail "cannot write $2"
  staging=$(mktemp "${2%/*}/.restore.XXXXXXXX") || fail "cannot write $2"
  cp -p "$backup/$1" "$staging" 2> /dev/null || fail "cannot write $2"
  mv -f "$staging" "$2" || fail "cannot write $2"
  staging=''
}
# into <mount> <archive> <digest> [<skip>]: empty, unpack, recompute the content digest.
into() {
  n=$((n + 1))
  helper restore "$1" < "$backup/$2" > /dev/null || fail "cannot unpack $2"
  n=$((n + 1))
  sum=$(helper digest "$1,readonly" "${4:-}" < /dev/null) || fail "cannot digest $2"
  [ "$sum" = "$3  -" ] || fail "content digest mismatch after unpacking $2"
}
step='writing .env and deploy/'
while IFS= read -r path; do
  case $path in deploy/*) put "$path" "./$path" ;; esac
done < "$tmp/listed"
put env ./.env
chmod 600 ./.env || fail 'cannot write .env'
step='stopping the services'
compose stop --timeout 30 > /dev/null || fail 'cannot stop the services'
for name in dsh-team-platform dsh-team-documentserver dsh-team-documentserver-net; do halted "$name"; done
step='removing the employee containers'
names=$(docker ps -a --filter label=dsh-team.user --format '{{.Names}}' 2> /dev/null) ||
  fail 'cannot list the employee containers'
set --
while IFS= read -r container; do
  case $container in dsh-team-u-*) set -- "$@" "$container" ;; esac
done << EOF
$names
EOF
if [ "$#" -gt 0 ]; then
  docker stop --time 30 "$@" > /dev/null || fail 'cannot stop the employee containers'
  docker rm "$@" > /dev/null || fail 'cannot remove the employee containers'
fi
step='disconnecting employee networks'
detach_employee_networks stopped
while IFS=' ' read -r name user archive digest; do
  [ -n "$name" ] || continue
  step="restoring $name"
  if ! printf '%s\n' "$present" | grep -q -x -F -e "$name"; then
    docker volume create --label "dsh-team.user=$user" "$name" > /dev/null || fail "cannot create $name"
  fi
  into "type=volume,src=$name,dst=/dsh-team-volume" "$archive" "$digest"
done << EOF
$records
EOF
step="restoring $data"
[ -d "$data" ] || mkdir -p "$data" || fail "cannot create $data"
into "type=bind,\"src=$data\",dst=/dsh-team-volume" platform-data.tar "$data_digest" admin.token
step="restoring $managed"
[ -d "$managed" ] || mkdir -p "$managed" || fail "cannot create $managed"
into "type=bind,\"src=$managed\",dst=/dsh-team-volume" managed-config.tar "$managed_digest"
step='creating the containers'
compose up --no-start > /dev/null || fail 'cannot create the containers'
current=$(docker container inspect --format \
  '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name .Destination}}{{end}}{{end}}' \
  dsh-team-documentserver 2> /dev/null) || fail 'cannot inspect dsh-team-documentserver'
while IFS= read -r line; do
  [ -n "$line" ] || continue
  archive=${line%% *}
  line=${line#* }
  digest=${line%% *}
  mount=${line#* }
  step="restoring the Document Server volume $mount"
  volume=''
  while IFS= read -r entry; do
    if [ "${entry#* }" = "$mount" ]; then volume=${entry%% *}; fi
  done << EOF
$current
EOF
  [ -n "$volume" ] || fail "dsh-team-documentserver has no volume at $mount"
  into "type=volume,src=$volume,dst=/dsh-team-volume" "$archive" "$digest"
done << EOF
$mounts
EOF
step='starting the services'
compose up -d --wait > /dev/null || fail 'cannot start the services'
healthy || fail 'the platform is not healthy'
step=''
printf 'restore: restored %s\n' "$backup"
