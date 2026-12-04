#!/bin/sh
# deploy/import.sh [--verify-only] <package-dir>: verifies an offline package against its
# manifest.sha256 before any docker call, then loads the three image archives and requires each tag
# to resolve to the manifest or config digest images.json records for it. Contract and portable
# options: openspec/changes/stage-3-agents-offline-capacity/tasks.md group 26.
set -eu
export LC_ALL=C

usage() {
  echo 'usage: deploy/import.sh [--verify-only] <package-dir>' >&2
  exit 2
}
# printf, never echo (dash's echo expands backslashes). Any tool error, grep's 2 too, fails closed.
fail() {
  printf 'import: %s\n' "$*" >&2
  exit 1
}
# clean <file> <reason>: only newlines, bytes 0x80-0xFF and printable ASCII other than backslash.
clean() {
  tr -d '\n\040-\133\135-\176\200-\377' < "$1" > "$1.bytes" || fail 'cannot read the package'
  [ ! -s "$1.bytes" ] || fail "$2"
}
# paths <file> <source>: relative paths, no empty, . or .. component, once each; sorts to .sorted.
paths() {
  clean "$1" "$2: forbidden byte in a path"
  grep -v -x -E '[^/]+(/[^/]+)*' "$1" > "$1.bad" || [ "$?" -eq 1 ] || fail 'cannot read the package'
  grep -E '(^|/)\.\.?(/|$)' "$1" >> "$1.bad" || [ "$?" -eq 1 ] || fail 'cannot read the package'
  [ ! -s "$1.bad" ] || fail "$2: invalid path"
  { sort "$1" > "$1.sorted" && uniq -d "$1.sorted" > "$1.dup"; } || fail 'cannot read the package'
  [ ! -s "$1.dup" ] || fail "$2: duplicate path $(sed -n -e 1p "$1.dup")"
}
# hex <value> <length>: exactly <length> lowercase hexadecimal digits.
hex() {
  case $1 in '' | *[!0-9a-f]*) return 1 ;; esac
  [ "${#1}" -eq "$2" ]
}
# value <role> <key>: the value of <key> on that role's images.json line.
value() {
  sed -n -e "s/^    {\"role\": \"$1\", .* \"$2\": \"\([^\"]*\)\".*/\1/p" images.json
}
# entry <role> <tag> <separator>: that role's layout line from validated digests; archive listed.
entry() {
  grep -q -x -F "images/$1.tar" "$tmp/listed" || fail "missing images/$1.tar"
  m=$(value "$1" manifest)
  c=$(value "$1" config)
  if ! hex "${m#sha256:}" 64 || ! hex "${c#sha256:}" 64; then
    fail 'images.json does not match the layout'
  fi
  printf '    {"role": "%s", "archive": "images/%s.tar", "tag": "%s", ' "$1" "$1" "$2"
  printf '"manifest": "sha256:%s", "config": "sha256:%s"}%s\n' "${m#sha256:}" "${c#sha256:}" "$3"
}

verify_only=false
if [ "$#" -gt 0 ] && [ "$1" = --verify-only ]; then
  verify_only=true
  shift
fi
if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then usage; fi
case $1 in -*) usage ;; esac
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
CDPATH='' cd "$1" 2> /dev/null || fail "cannot enter $1"

[ -f manifest.sha256 ] || fail 'missing manifest.sha256'
[ -f images.json ] || fail 'missing images.json'

# The file set: no newline in any name, only directories and regular files (links never followed).
nl='
'
find . -name "*$nl*" -print 2> /dev/null > "$tmp/newline" || fail 'cannot list the package'
[ ! -s "$tmp/newline" ] || fail 'a file name contains a newline'
find . ! -type d ! -type f -print 2> /dev/null > "$tmp/other" || fail 'cannot list the package'
# Such a name has passed no grammar check: drop control bytes and backslashes before printing it.
other=$(sed -n -e '1s|^\./||p' "$tmp/other" | tr -d '\000-\037\134\177')
[ ! -s "$tmp/other" ] || fail "not a regular file: $other"
find . -type f ! -path ./manifest.sha256 -print 2> /dev/null > "$tmp/found" || fail 'cannot list the package'
sed -e 's|^\./||' "$tmp/found" > "$tmp/files" || fail 'cannot list the package'
paths "$tmp/files" package

# The manifest, copied once: "<64 lowercase hex><two spaces><path>\n" lines, path at byte 67.
cp manifest.sha256 "$tmp/manifest" 2> /dev/null || fail 'cannot read manifest.sha256'
[ -s "$tmp/manifest" ] || fail 'manifest.sha256 is empty'
clean "$tmp/manifest" 'manifest.sha256: forbidden byte'
[ -z "$(tail -c 1 "$tmp/manifest")" ] || fail 'manifest.sha256: last line lacks a newline'
grep -v -x -E '[0-9a-f]{64}  .+' "$tmp/manifest" > "$tmp/malformed" || [ "$?" -eq 1 ] ||
  fail 'cannot read the package'
[ ! -s "$tmp/malformed" ] || fail 'manifest.sha256: malformed line'
cut -c 67- "$tmp/manifest" > "$tmp/listed" || fail 'cannot read the package'
paths "$tmp/listed" manifest.sha256
if grep -q -x -F manifest.sha256 "$tmp/listed"; then fail 'manifest.sha256 lists itself'; fi

comm -23 "$tmp/listed.sorted" "$tmp/files.sorted" > "$tmp/missing" || fail 'cannot read the package'
[ ! -s "$tmp/missing" ] || fail "missing $(sed -n -e 1p "$tmp/missing")"
comm -13 "$tmp/listed.sorted" "$tmp/files.sorted" > "$tmp/extra" || fail 'cannot read the package'
[ ! -s "$tmp/extra" ] || fail "unlisted $(sed -n -e 1p "$tmp/extra")"
while IFS= read -r line; do
  path=${line#*  }
  sum=$(sha256sum 2> /dev/null < "$path") || fail "cannot read $path"
  [ "${sum%% *}" = "${line%%  *}" ] || fail "digest mismatch: $path"
done < "$tmp/manifest"

# images.json must equal, byte for byte, the fixed layout rebuilt from its own validated values.
platform=$(value platform tag | sed -n -e 's/^dsh-team-platform://p')
user=$(value user tag | sed -n -e 's/^dsh-team-user://p')
if ! hex "$platform" 12 || ! hex "$user" 12; then fail 'images.json does not match the layout'; fi
{
  printf '{\n  "images": [\n'
  entry platform "dsh-team-platform:$platform" ,
  entry user "dsh-team-user:$user" ,
  entry documentserver onlyoffice/documentserver:9.4.0 ''
  printf '  ]\n}\n'
} > "$tmp/layout"
cmp -s "$tmp/layout" images.json || fail 'images.json does not match the layout'
[ "$platform" = "$user" ] || fail 'images.json: platform and user tags differ'

if $verify_only; then exit 0; fi
for role in platform user documentserver; do
  docker load --input "images/$role.tar" || fail "docker load failed: images/$role.tar"
done
for role in platform user documentserver; do
  tag=$(value "$role" tag)
  id=$(docker image inspect --format '{{.Id}}' "$tag") || fail "cannot inspect $tag"
  if [ "$id" != "$(value "$role" manifest)" ] && [ "$id" != "$(value "$role" config)" ]; then
    fail "unexpected image ID for $tag"
  fi
done
