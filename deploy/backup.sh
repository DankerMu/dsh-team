#!/bin/sh
# deploy/backup.sh [--force] <backup-dir>, run in the deployment directory: busy check, stop the
# platform, the employee instances and the Document Server, archive through one-shot helper
# containers, restart. Contract, backup.json layout and messages:
# openspec/changes/stage-3-agents-offline-capacity/tasks.md group 32 (design decision 14).
set -eu
export LC_ALL=C
umask 077

usage() {
  echo 'usage: deploy/backup.sh [--force] <backup-dir>' >&2
  exit 2
}
# printf, never echo (dash's echo expands backslashes).
fail() {
  printf 'backup: %s\n' "$*" >&2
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
# The same text in deploy/restore.sh (the scripts stand alone; a test compares the two copies).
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
# helper <mode> <mount> [<skip>]: the next one-shot helper, as root, without network.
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
inspect() {
  docker container inspect --format "$2" "$1" 2> /dev/null
}
# setting <key>: that key's value in the platform container's environment, nothing else of it.
setting() {
  line=$(inspect dsh-team-platform \
    "{{range .Config.Env}}{{if eq (index (split . \"=\") 0) \"$1\"}}{{.}}{{end}}{{end}}") ||
    fail 'cannot inspect dsh-team-platform'
  case $line in "$1="?*) value=${line#"$1="} ;; *) fail "dsh-team-platform has no $1" ;; esac
  canonical "$value" || [ "$1" = PLATFORM_USER_IMAGE ] || fail "$1 is not a canonical absolute path"
  plain "$value" || fail "$1 contains a quote, a backslash or a control character"
}
image_id() {
  hex "${1#sha256:}" 64 && [ "$1" = "sha256:${1#sha256:}" ]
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
  case $target/ in "$1"/*) return 0 ;; esac
  if [ -L "$1" ]; then
    real=$(CDPATH='' cd "$1" 2> /dev/null && pwd -P) || fail "cannot resolve $1"
  elif [ -e "$1" ]; then
    up=${1%/*}
    real=$(CDPATH='' cd "${up:-/}" 2> /dev/null && pwd -P) || fail "cannot resolve $1"
    real=${real%/}/${1##*/}
  else
    return 1
  fi
  case $target/ in "$real"/*) return 0 ;; esac
  return 1
}

# The restore manifest can represent only regular files below real directories. Check the
# source before stopping services and the copy again before generating its manifest.
check_deploy_tree() {
  invalid=$(find "$1" \( ! -type d ! -type f -o -name '*[[:cntrl:]]*' -o -name '*\\*' \) \
    -print 2> /dev/null) || fail 'cannot list deploy/'
  if [ -n "$invalid" ] || [ ! -f "$1/compose.yml" ]; then
    fail 'deploy/ contains an unsupported entry or file name'
  fi
}

force=false
if [ "$#" -gt 0 ] && [ "$1" = --force ]; then
  force=true
  shift
fi
if [ "$#" -ne 1 ]; then usage; fi
case $1 in -* | '') usage ;; esac
if [ ! -f .env ] || [ ! -f deploy/compose.yml ]; then
  fail 'run deploy/backup.sh in the deployment directory'
fi
check_deploy_tree deploy
target=$1
while :; do case $target in ?*/) target=${target%/} ;; *) break ;; esac; done
name=${target##*/}
case $target in */*) parent=${target%/*} ;; *) parent=. ;; esac
case $name in '' | . | ..) fail "invalid backup directory: $1" ;; esac
if [ -e "$target" ] || [ -L "$target" ]; then fail "$target exists"; fi
if [ -e "$target.work" ] || [ -L "$target.work" ]; then fail "$target.work exists"; fi
dir=$(CDPATH='' cd "${parent:-/}" 2> /dev/null && pwd -P) || fail "cannot enter ${parent:-/}"
deployment=$(pwd -P) || fail 'cannot resolve the deployment directory'
target=${dir%/}/$name
work=''
stopped=false
detach_pending=false
# From the first stop on, every failure and HUP, INT or TERM removes .work and restarts what the
# script stopped; the employee instances stay stopped.
finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    [ -z "$work" ] || rm -rf "$work" || :
    # Even an interrupted or partial stop can leave employee networks to retire on startup.
    # A failed detach reports its own cause and must not prevent the restart attempt.
    if $detach_pending; then detach_employee_networks partial || :; fi
    if $stopped; then compose up -d > /dev/null || printf 'backup: cannot restart the services\n' >&2; fi
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

image=$(inspect dsh-team-platform '{{.Image}}') || fail 'no container dsh-team-platform'
platform_tag=$(inspect dsh-team-platform '{{.Config.Image}}') || fail 'cannot inspect dsh-team-platform'
setting PLATFORM_DATA_DIR
data=$value
setting PLATFORM_MANAGED_CONFIG_DIR
managed=$value
setting PLATFORM_USER_IMAGE
user_tag=$value
user_id=$(docker image inspect --format '{{.Id}}' "$user_tag" 2> /dev/null) ||
  fail "cannot inspect $user_tag"
ds_id=$(inspect dsh-team-documentserver '{{.Image}}') || fail 'no container dsh-team-documentserver'
ds_tag=$(inspect dsh-team-documentserver '{{.Config.Image}}') ||
  fail 'cannot inspect dsh-team-documentserver'
mounts=$(inspect dsh-team-documentserver \
  '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name .Destination}}{{end}}{{end}}') ||
  fail 'cannot inspect dsh-team-documentserver'
for value in "$image" "$user_id" "$ds_id"; do image_id "$value" || fail "unexpected image ID: $value"; done
for value in "$platform_tag" "$ds_tag"; do
  plain "$value" || fail 'an image tag contains a quote, a backslash or a control character'
done
mounts=$(printf '%s\n' "$mounts" | sed -e '/^$/d' | sort -t ' ' -k 2) ||
  fail 'cannot read the Document Server mounts'
while IFS= read -r line; do
  [ -n "$line" ] || continue
  case ${line%% *} in '' | [!A-Za-z0-9]* | *[!A-Za-z0-9_.-]*) fail 'unexpected Document Server volume' ;; esac
  canonical "${line#* }" || fail 'a Document Server mount path is not canonical'
done << EOF
$mounts
EOF
case $target/ in "$deployment"/deploy/*) inside=true ;; *) inside=false ;; esac
if $inside || inside "$data" || inside "$managed"; then
  fail "the backup directory is inside $data, $managed or deploy/"
fi

# The busy check, before anything stops: only exit 0 with empty output is idle.
tab=$(printf '\t')
field='[^[:cntrl:]"\]+'
lines='^'$field$tab$field$tab'(回合运行中|编辑器打开|状态未知)$'
reason=''
busy=''
rc=0
help=$(compose exec -T platform node platform/dist/cli.js --help 2> /dev/null) || rc=$?
if [ "$rc" -ne 0 ]; then
  reason=忙碌状态无法确认
else
  rc=0
  printf '%s\n' "$help" | grep -E '(^|[^[:alnum:]_])busy([^[:alnum:]_]|$)' > /dev/null || rc=$?
  if [ "$rc" -ne 0 ]; then
    reason='忙碌状态未知（平台早于忙碌检查）'
  else
    # Append the status before command substitution strips trailing newlines. Map NUL to
    # another invalid control byte because the shell cannot store NUL in a variable.
    reply=$(
      {
        rc=0
        compose exec -T platform node platform/dist/cli.js busy 2> /dev/null || rc=$?
        printf ':%s' "$rc"
      } | tr '\000' '\001'
    ) || reply=''
    rc=${reply##*:}
    busy=${reply%:*}
    if [ "$rc" != 0 ] || [ -n "$busy" ]; then
      nl='
'
      bad=0
      printf '%s' "$busy" | grep -v -E "$lines" > /dev/null || bad=$?
      if [ "$rc" != 1 ] || [ "${busy%"$nl"}" = "$busy" ] || [ "$bad" -ne 1 ]; then
        reason=忙碌状态无法确认
        busy=''
      else
        busy=${busy%"$nl"}
      fi
    fi
  fi
fi
interrupted=''
if [ -n "$reason" ]; then
  interrupted="    {\"reason\": \"$reason\"}"
  if $force; then printf 'backup: interrupted: %s\n' "$reason"; else printf 'backup: %s\n' "$reason" >&2; fi
fi
while IFS="$tab" read -r id email why; do
  [ -n "$id" ] || continue
  interrupted="$interrupted${interrupted:+
}    {\"user\": \"$id\", \"reason\": \"$why\"}"
  if $force; then
    printf 'backup: interrupted: %s\t%s\n' "$id" "$why"
  else
    printf 'backup: %s\t%s\n' "$email" "$why" >&2
  fi
done << EOF
$busy
EOF
if [ -n "$interrupted" ] && ! $force; then
  fail '忙碌或状态未知，什么都没有停止；确认没有员工在工作后加 --force 重跑'
fi

mkdir -m 700 "$target.work" 2> /dev/null || fail "cannot create $target.work"
work=$target.work
stopped=true
compose stop --timeout 30 platform > /dev/null || fail 'cannot stop the platform'
halted dsh-team-platform
detach_pending=true
# Only the platform creates employee containers and volumes: listed once it has stopped.
names=$(docker ps --filter label=dsh-team.user --format '{{.Names}}' 2> /dev/null) ||
  fail 'cannot list the employee containers'
listed=$(docker volume ls --format '{{.Name}}' 2> /dev/null) || fail 'cannot list the volumes'
listed=$(printf '%s\n' "$listed" | sed -n -e '/^dsh-team-home-/p' -e '/^dsh-team-work-/p' | sort) ||
  fail 'cannot list the volumes'
while IFS= read -r volume; do
  [ -n "$volume" ] || continue
  label=$(docker volume inspect --format '{{index .Labels "dsh-team.user"}}' "$volume" 2> /dev/null) ||
    fail "cannot inspect $volume"
  id=${volume#dsh-team-????-}
  case $id in *[!a-z0-9]*) fail "invalid employee volume: $volume" ;; esac
  if [ "${#id}" -ne 12 ] || [ "$label" != "$id" ]; then fail "invalid employee volume: $volume"; fi
done << EOF
$listed
EOF
set --
while IFS= read -r container; do
  case $container in dsh-team-u-*) set -- "$@" "$container" ;; esac
done << EOF
$names
EOF
if [ "$#" -gt 0 ]; then
  docker stop --time 30 "$@" > /dev/null || fail 'cannot stop the employee containers'
fi
detach_pending=false
detach_employee_networks stopped
compose stop --timeout 30 documentserver > /dev/null || fail 'cannot stop the Document Server'
halted dsh-team-documentserver
time=$(date -u +%Y-%m-%dT%H:%M:%SZ) || fail 'cannot read the time'

# archive <file> <mount> [<skip>]: the stream into .work/<file>, its digest compared with the one
# the helper computed while writing it; then the content digest into $sum.
archive() {
  n=$((n + 1))
  helper archive "$2,readonly" "${3:-}" < /dev/null > "$work/$1" 2> "$work/helper.err" ||
    fail "cannot archive $1"
  said=$(tail -n 1 "$work/helper.err") || fail "cannot archive $1"
  rm -f "$work/helper.err" || fail "cannot archive $1"
  written=$(sha256sum < "$work/$1") || fail "cannot read $1"
  if ! hex "${said%  -}" 64 || [ "$said" != "${written%% *}  -" ]; then
    fail "the archive stream and $1 differ"
  fi
  n=$((n + 1))
  sum=$(helper digest "$2,readonly" "${3:-}" < /dev/null) || fail "cannot digest $1"
  sum=${sum%  -}
  hex "$sum" 64 || fail "cannot digest $1"
}
archive platform-data.tar "type=bind,\"src=$data\",dst=/dsh-team-volume" admin.token
data_digest=$sum
archive managed-config.tar "type=bind,\"src=$managed\",dst=/dsh-team-volume"
managed_digest=$sum
entries=''
while IFS= read -r volume; do
  [ -n "$volume" ] || continue
  archive "volume-$volume.tar" "type=volume,src=$volume,dst=/dsh-team-volume"
  entries="$entries${entries:+
}    {\"name\": \"$volume\", \"user\": \"${volume#dsh-team-????-}\", \"archive\": \"volume-$volume.tar\", \"digest\": \"$sum\"}"
done << EOF
$listed
EOF
k=0
mountlist=''
while IFS= read -r line; do
  [ -n "$line" ] || continue
  k=$((k + 1))
  archive "documentserver-$k.tar" "type=volume,src=${line%% *},dst=/dsh-team-volume"
  mountlist="$mountlist${mountlist:+
}    {\"mount\": \"${line#* }\", \"archive\": \"documentserver-$k.tar\", \"digest\": \"$sum\"}"
done << EOF
$mounts
EOF
{ cp .env "$work/env" && chmod 600 "$work/env"; } 2> /dev/null || fail 'cannot copy .env'
cp -R -P -p deploy "$work/deploy" 2> /dev/null || fail 'cannot copy deploy/'
check_deploy_tree "$work/deploy"
find "$work/deploy" -type d -exec chmod 700 {} + || fail 'cannot copy deploy/'

# array <key> <items> [,]: the fixed layout of one array, `[]` when empty.
array() {
  if [ -z "$2" ]; then
    printf '  "%s": []%s\n' "$1" "${3:-}"
  else
    printf '  "%s": [\n' "$1"
    printf '%s\n' "$2" | sed -e '$!s/$/,/'
    printf '  ]%s\n' "${3:-}"
  fi
}
{
  printf '{\n  "time": "%s",\n  "images": [\n' "$time"
  printf '    {"role": "platform", "tag": "%s", "id": "%s"},\n' "$platform_tag" "$image"
  printf '    {"role": "user", "tag": "%s", "id": "%s"},\n' "$user_tag" "$user_id"
  printf '    {"role": "documentserver", "tag": "%s", "id": "%s"}\n  ],\n' "$ds_tag" "$ds_id"
  printf '  "dataDir": "%s", "dataDigest": "%s",\n' "$data" "$data_digest"
  printf '  "managedConfigDir": "%s", "managedConfigDigest": "%s",\n' "$managed" "$managed_digest"
  array volumes "$entries" ,
  array documentServerVolumes "$mountlist" ,
  array interrupted "$interrupted"
  printf '}\n'
} > "$work/backup.json" || fail 'cannot write backup.json'
files=$(cd "$work" && find . -type f -print) || fail 'cannot list the backup'
files=$(printf '%s\n' "$files" | sed -e 's|^\./||' | sort) || fail 'cannot list the backup'
while IFS= read -r file; do
  written=$(sha256sum < "$work/$file") || fail "cannot read $file"
  printf '%s  %s\n' "${written%% *}" "$file"
done > "$work/manifest.sha256" << EOF
$files
EOF
if [ -e "$target" ] || [ -L "$target" ]; then fail "$target exists"; fi
mv "$work" "$target" || fail "cannot rename $work"
work=''
stopped=false
rc=0
compose up -d > /dev/null || rc=$?
if [ "$rc" -eq 0 ]; then healthy || rc=$?; fi
[ "$rc" -eq 0 ] || fail "备份已完成，服务没有恢复运行：$target"
printf 'backup: wrote %s\n' "$target"
