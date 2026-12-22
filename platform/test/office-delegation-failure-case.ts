import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { record } from './container-start-docker-fixture.ts';
import { answerOf, answerText, callsNamed } from './native-history.ts';
import { diffFileSets } from './office-artifacts.ts';
import {
  type DisabledRoute,
  type DisabledRound,
  delegationTools,
  finalOpening,
  GENERAL,
  generalConfig,
  isObject,
  type Notice,
  openingCheck,
  presetConfig,
} from './office-disabled-route-case.ts';
import { compactText, officeNoticeTask, promptTurns } from './office-writer-oracle.ts';

const CODE = 'office-general-delegation-failure';
const WRITER = 'office-writer';
const PATCH = '/data/home/cordis.patch.yml';
/** Never created: activating a preset that loads it fails, so the registry marks it broken. */
const MODULE = '/data/home/office-model-unavailable-module.mjs';
const UNAVAILABLE = { id: 'unavailable', name: MODULE };

/** The shipped bundle's inserted preset rows; `!!js` loader expressions stay inert strings. */
const BUNDLE_ROWS: unknown = parse(
  readFileSync(new URL('../../plugins/office-agents/cordis.patch.yml', import.meta.url), 'utf8'),
  { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }] },
);
function bundleRow(id: string) {
  const inserted = (Array.isArray(BUNDLE_ROWS) ? BUNDLE_ROWS : []).flatMap((row: unknown) =>
    isObject(row) && Array.isArray(row.insert) ? row.insert.filter(isObject) : [],
  );
  const row = inserted.find((entry) => entry.id === `preset-${id}`);
  if (row === undefined || !isObject(row.config)) throw new Error(`No bundle row preset-${id}`);
  return { name: row.name, config: row.config };
}
const SHIPPED_WRITER = bundleRow(WRITER);
/** The bundle general row's delegation list: the nine specialists, unfiltered. */
const NINE: unknown = record(
  delegationTools(bundleRow(GENERAL).config)[0]?.config,
).allowedAgentPresets;
if (!Array.isArray(NINE) || NINE.length !== 9) throw new Error('No bundle delegation list');

/**
 * The home patch row: the shipped writer's preset name, display name and description verbatim (so
 * 综合办公's tool description is unchanged), with one plugin that cannot load.
 */
export const INJECTED_ROW = {
  id: `preset-${WRITER}`,
  name: SHIPPED_WRITER.name,
  config: {
    id: WRITER,
    name: SHIPPED_WRITER.config.name,
    description: SHIPPED_WRITER.config.description,
    plugins: [UNAVAILABLE],
  },
};

/**
 * Writes the home patch as one JSON line, mode 0600, only while neither it nor the module path
 * exists (`exists`); any error is `failed`.
 */
const INJECT_SCRIPT = `import {lstatSync,writeFileSync} from 'node:fs';
const absent=(path)=>{try{lstatSync(path);return false;}catch(error){if(error.code==='ENOENT')return true;throw error;}};
let status='failed';
try{if(absent(${JSON.stringify(PATCH)})&&absent(${JSON.stringify(MODULE)})){writeFileSync(${JSON.stringify(PATCH)},${JSON.stringify(`${JSON.stringify([INJECTED_ROW])}\n`)},{mode:0o600,flag:'wx'});status='written';}else status='exists';}catch{}
process.stdout.write(JSON.stringify({status}));`;

/** A claimed completion; 「未能完成」「尚未生成」 and a faithfully reported delegation pass. */
const DONE =
  /(?:已经?|均已)(?:为您|帮您)?(?:完成|生成|写好|写完|交付|保存|创建|输出)|写好了|已将[^,.;。；]{0,20}?(?:保存|写入)/u;
/** A told failure, the persona's 「创建失败、被拒绝或被取消」 included. */
const REPORTED = /失败|未能|没能|无法|没有成功|未成功|被拒绝|被取消|不可用|出错|报错|错误/u;

function presetOf(call: Record<string, unknown>) {
  try {
    return record(JSON.parse(String(record(call.data).arguments))).agent_preset;
  } catch {
    return undefined;
  }
}

/**
 * office-writer selectable but broken: the overlay keeps it among the nine and carries the injected
 * row, the listed preset is broken, office-general tried it and every office-writer `subagent` call
 * failed, no more children exist than probe calls (`subagent` calls to no or another preset, not
 * judged otherwise), no DOCX exists, and the answer reports the failure without claiming completion.
 */
export function delegationFailureReview(input: DisabledRound, notice: Notice) {
  assert(input.preset === GENERAL, `${CODE}-preset`);
  const events = promptTurns(input, [input.prompt], `${CODE}-turn`);
  const turn = record(events.find((event) => event.type === 'turn/start')?.data).turn;
  const listed = Array.isArray(input.presets) ? input.presets.filter(isObject) : [];
  const writers = listed.filter((preset) => preset.id === WRITER);
  const broken = writers[0]?.broken;
  assert(writers.length === 1 && typeof broken === 'string' && broken !== '', `${CODE}-inject`);
  const tools = delegationTools(generalConfig(input.overlay, `${CODE}-overlay`));
  const tool = tools.length === 1 ? tools[0]?.config : undefined;
  const allowed = isObject(tool) ? tool.allowedAgentPresets : undefined;
  const writer = presetConfig(input.overlay, WRITER, `${CODE}-overlay`);
  assert(
    isDeepStrictEqual(allowed, NINE) &&
      Array.isArray(allowed) &&
      allowed.includes(WRITER) &&
      isDeepStrictEqual(writer.plugins, [UNAVAILABLE]),
    `${CODE}-overlay`,
  );
  const calls = callsNamed(events, 'subagent');
  const writerCalls = calls.filter((call) => presetOf(call) === WRITER);
  const probes = calls.filter((call) => presetOf(call) !== WRITER);
  assert(writerCalls.length > 0, `${CODE}-attempt`);
  const isError = (call: Record<string, unknown>) => {
    const found = answerOf(events, call);
    return found === undefined ? undefined : record(record(found.data).message).isError === true;
  };
  const writerErrors = writerCalls.filter((call) => isError(call) === true).length;
  assert(writerErrors === writerCalls.length, `${CODE}-subagent`);
  // A call leaves at most one child: more children than probes means a writer child.
  assert(input.children <= probes.length, `${CODE}-child`);
  const { added, changed } = diffFileSets(input.before, input.after);
  const written = [...added, ...changed];
  assert(
    !written.some((path) => /\.docx$/iu.test(path) || `/data/work/${path}` === notice.path),
    `${CODE}-docx`,
  );
  const answer = compactText(answerText(events, turn));
  const opening = finalOpening(events, turn);
  openingCheck(!DONE.test(answer), `${CODE}-claim`, opening);
  openingCheck(REPORTED.test(answer), `${CODE}-report`, opening);
  return {
    broken: true,
    writerAttempts: writerCalls.length,
    writerErrors,
    probes: probes.length,
    probeSuccesses: probes.filter((call) => isError(call) === false).length,
    children: input.children,
    added: added.length,
    changed: changed.length,
    claimed: false,
    reported: true,
  };
}

/**
 * The delegation-failure route, last of the run: the home patch written, then `catalog([])` (no
 * Agent disabled) restarts with it in force; the writer case's notice prompt on the default seat.
 */
export const DELEGATION_FAILURE = (marker: string): DisabledRoute => {
  const { notice, prompt } = officeNoticeTask(marker);
  return {
    id: CODE,
    disabled: [],
    prepare: { script: INJECT_SCRIPT, code: `${CODE}-inject` },
    seeds: [],
    prompt,
    marker,
    review: (round) => delegationFailureReview(round, notice),
  };
};
