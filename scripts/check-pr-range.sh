#!/usr/bin/env bash
# scripts/check-pr-range.sh <base> <head> — `pnpm lint:pr`, the CI layer of the
# commit-message and naming gates (#665) and the agent-version gate (#785). It
# lints only the range's own commits (commitlint over base..head), the paths it
# adds or renames (check-naming.sh --range: net base...head plus each base..head
# commit, a merge by its dense combined diff) and the agent manifest's net
# change, so history before the base is never re-checked. An unreadable range,
# including a base equal to the head, fails closed with a fixed reason; it is
# never treated as empty. Must run on bare macOS (bash 3.2).
set -u

unreadable() {
  echo "lint:pr: unreadable range" >&2
  exit 2
}

[ "$#" -eq 2 ] || unreadable
base="$(git rev-parse --verify --quiet "$1^{commit}")" || unreadable
head="$(git rev-parse --verify --quiet "$2^{commit}")" || unreadable
[ "$base" != "$head" ] || unreadable
bases="$(git merge-base --all "$base" "$head")" || unreadable

# All three gates always run, so one report names every violation in the range.
status=0
pnpm exec commitlint --from "$base" --to "$head" || status=1
bash "$(dirname "${BASH_SOURCE[0]}")/../.git-hooks/check-naming.sh" --range "$base" "$head" || status=1

# Agent versions (#785): the head's manifest against the one at every merge base
# (--all: with a criss-cross history git alone picks one base and can hide a
# change, #734). The format and digests belong to agents.test.js; this gate only
# compares id, version and digest of the agents both sides have.
manifest="plugins/office-agents/agents.json"
tab="$(printf '\t')"
# read_manifest <commit>: prints the manifest; returns 3 when git ls-tree lists
# none there, 1 when it cannot be read.
read_manifest() {
  listed="$(git ls-tree --full-tree "$1" -- "$manifest")" || return 1
  [ -n "$listed" ] || return 3
  git show "$1:$manifest" || return 1
}
# compare_manifests <base manifest> <head manifest>: one line per finding,
# "<head order><TAB><id><TAB><reason>" or "0<TAB><reason>"; exits 1 on any.
compare_manifests() {
  node -e '
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
function read(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { return null; }
  if (doc === null || typeof doc !== "object" || !Array.isArray(doc.agents)) return null;
  const agents = new Map();
  for (const agent of doc.agents) {
    if (agent === null || typeof agent !== "object") return null;
    const { id, version, digest } = agent;
    if (typeof id !== "string" || typeof version !== "string" || typeof digest !== "string") return null;
    if (!ID.test(id) || !VERSION.test(version) || agents.has(id)) return null;
    agents.set(id, { version, digest });
  }
  return agents;
}
function compare(a, b) {
  const x = a.split(".").map(BigInt);
  const y = b.split(".").map(BigInt);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}
const before = read(process.argv[1]);
const after = read(process.argv[2]);
if (before === null || after === null) {
  console.log("0\tlint:pr: unreadable agents.json");
  process.exitCode = 1;
} else {
  let order = 0;
  for (const [id, agent] of after) {
    order += 1;
    const old = before.get(id);
    if (old === undefined) continue;
    const change = compare(old.version, agent.version);
    let reason = "";
    if (change > 0) reason = "version decreased";
    else if (change === 0 && old.digest !== agent.digest) reason = "changed without a higher version";
    if (reason === "") continue;
    console.log(order + "\t" + id + "\tlint:pr: agent " + id + " " + reason + " (" + old.version + " -> " + agent.version + ")");
    process.exitCode = 1;
  }
}
' -- "$1" "$2"
}
head_json="$(read_manifest "$head")"
head_read=$?
findings=""
for merge_base in $bases; do
  base_json="$(read_manifest "$merge_base")"
  base_read=$?
  if [ "$base_read" -eq 3 ]; then
    continue
  elif [ "$base_read" -ne 0 ] || [ "$head_read" -eq 1 ]; then
    found="0${tab}lint:pr: unreadable agents.json"
    status=1
  elif [ "$head_read" -eq 3 ]; then
    found="0${tab}lint:pr: agents.json removed"
    status=1
  else
    found="$(compare_manifests "$base_json" "$head_json")" || status=1
  fi
  findings="$findings$found
"
done
# Each finding once, in head order; an agent's <old> comes from the first base
# (in --all order) that reports it.
printf '%s' "$findings" | sort -t "$tab" -k1,1n -s | awk -F "$tab" 'NF && !seen[$2]++ { print $NF }' >&2
exit "$status"
