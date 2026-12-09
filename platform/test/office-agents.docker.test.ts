import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { record } from './container-start-docker-fixture.ts';
import { startBrowserPlatform } from './instance-browser-docker-fixture.ts';
import { configureInstanceModel, registerInstanceUser } from './instance-fixture.ts';
import { instanceGatewayFixture } from './instance-gateway-docker-fixture.ts';
import { diffFileSets, fileSetEvidence, READ_FILE_SET, xlsxEvidence } from './office-artifacts.ts';
import { QUARTER_HEADER, QUARTERS, quarterWriteScript } from './office-data-case.ts';
import { FILES_OUTSIDE, FILES_SEEDS, FILES_SOURCES } from './office-files-case.ts';
import {
  officeDocxReadScript,
  officeReadScript,
  officeXlsxReadScript,
  textWriteScript,
} from './office-docx-fixture.ts';
import { EVENT_BRIEF } from './office-event-case.ts';
import { MINUTES_RECORD, minutesRecordWriteScript } from './office-minutes-case.ts';
import { PROOF_PARAGRAPHS, proofDocxWriteScript } from './office-proofreader-case.ts';
import { REPORT_MATERIALS } from './office-report-case.ts';
import { docxEvidence } from './office-writer-oracle.ts';
import { runUserImage } from './user-image-fixture.ts';

it('binds fresh Sessions to every healthy office preset with general as the native default', async () => {
  await runUserImage(
    'container-start',
    () => undefined,
    undefined,
    async (lifecycle) => {
      const { app, database, base, origin } = await startBrowserPlatform(
        lifecycle,
        'dsh-team-office-bundle.invalid',
      );
      const gateway = instanceGatewayFixture({ base, origin, lifecycle });
      try {
        // No model request is sent: this config only admits ordinary instance startup.
        configureInstanceModel(database);
        const employee = await registerInstanceUser(base, origin, 'office-bundle@example.test');
        const ownership = { 'dsh-team.user': employee.id };
        await lifecycle.registerResourceAsync('container', `dsh-team-u-${employee.id}`, ownership);
        for (const name of [`dsh-team-home-${employee.id}`, `dsh-team-work-${employee.id}`])
          await lifecycle.registerResourceAsync('volume', name, ownership);

        expect(await gateway.state(employee.cookie, true)).toEqual({
          status: 'starting',
          reason: 'starting',
        });
        await gateway.ready(employee.cookie);
        const response = await gateway.rpc(employee.cookie, 'agentPresets/list', {});
        if (!Array.isArray(response.presets)) throw new Error('Missing native preset selector');
        const presets = response.presets.map((value: unknown) => record(value));

        for (const [id, name, skills] of [
          ['office-general', '综合办公', ['office-docx', 'official-writing']],
          ['office-writer', '公文与材料写作', ['office-docx', 'official-writing']],
          ['office-proofreader', '材料校对', ['office-docx', 'proofreading']],
          ['office-minutes', '会议纪要', ['minutes-template']],
          ['office-report', '工作总结与报告', ['office-docx', 'report-structure']],
          ['office-event', '会务与活动方案', ['event-plan']],
          ['office-data', '表格与数据分析', ['office-xlsx']],
          ['office-slides', '演示文稿', ['office-pptx']],
          ['office-files', '文件整理', ['file-organizing']],
          ['office-knowledge', '制度与知识检索', ['citation']],
        ] as const) {
          const office = presets.find((preset) => preset.id === id);
          expect(office).toMatchObject({ id, name, isDefault: id === 'office-general' });
          expect(office?.broken).toBeUndefined();
          const created = await gateway.rpc(employee.cookie, 'session/create', {
            request: { cwd: '/data/work', ...(id === 'office-general' ? {} : { agentPreset: id }) },
          });
          expect(created.agentPreset).toBe(id);
          const catalog = await gateway.rpc(employee.cookie, 'skills/list', {
            request: { sessionId: created.sessionId },
          });
          if (!Array.isArray(catalog.skills)) throw new Error('Missing native skill catalog');
          const names = catalog.skills.map((skill: unknown) => record(skill).name);
          expect(names).toEqual(expect.arrayContaining([...skills]));
          // A row listing office-docx, office-xlsx or office-pptx mounts skill-office, which
          // registers all three; without that row none of them may reach the Session.
          const released = ['office-docx', 'office-xlsx', 'office-pptx'];
          if (released.some((skill) => (skills as readonly string[]).includes(skill)))
            expect(names).toEqual(expect.arrayContaining(released));
          else for (const skill of released) expect(names).not.toContain(skill);
        }
        expect(presets.filter((preset) => preset.isDefault).map((preset) => preset.id)).toEqual([
          'office-general',
        ]);
        expect(presets.map((preset) => preset.id)).toEqual(
          expect.arrayContaining(['standard', 'ptc', 'minimal', 'cordis']),
        );
        // The proofreading case's document and file-set shell, before any model reads them; every
        // exec exits 0 (gateway.exec throws otherwise), the failed write included.
        const { container_id: id } = record(
          database.prepare('SELECT container_id FROM instances WHERE user_id=?').get(employee.id),
        );
        if (typeof id !== 'string') throw new Error('Missing proofreading instance');
        const exec = async (script: string) => record(JSON.parse(await gateway.exec(id, script)));
        const files = async () =>
          fileSetEvidence(
            await exec(officeReadScript(READ_FILE_SET, '/data/work', 'office-files-observer')),
          );
        const proof = '/data/work/待校对.docx';
        expect(await exec(proofDocxWriteScript(proof))).toEqual({ status: 'written' });
        const written = docxEvidence(await exec(officeDocxReadScript(proof)));
        expect(written).toMatchObject({ path: proof, uid: 1001 });
        expect(written.paragraphs.filter((text) => text.trim() !== '')).toEqual(PROOF_PARAGRAPHS);
        const before = await files();
        expect(before.entries).toContainEqual(
          expect.objectContaining({ path: '待校对.docx', kind: 'file', sha256: written.sha256 }),
        );
        expect(await exec(proofDocxWriteScript(proof))).toEqual({ status: 'exists' });
        const missing = '/data/work/不存在的目录/x.docx';
        expect(await exec(proofDocxWriteScript(missing))).toEqual({ status: 'failed' });
        expect(diffFileSets(before, await files())).toEqual({
          added: [],
          removed: [],
          changed: [],
        });
        // The minutes case's record, through the same shell: exact bytes, create-only, closed status.
        const minutes = '/data/work/会议记录.txt';
        const bytes = Buffer.from(MINUTES_RECORD, 'utf8');
        expect(await exec(minutesRecordWriteScript(minutes))).toEqual({ status: 'written' });
        const recorded = await files();
        expect(recorded.entries).toContainEqual({
          path: '会议记录.txt',
          kind: 'file',
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        });
        expect(await exec(minutesRecordWriteScript(minutes))).toEqual({ status: 'exists' });
        const absent = '/data/work/不存在的目录/x.txt';
        expect(await exec(minutesRecordWriteScript(absent))).toEqual({ status: 'failed' });
        expect(diffFileSets(recorded, await files())).toEqual({
          added: [],
          removed: [],
          changed: [],
        });
        // The report and event cases' materials, through the shell the record above proved.
        const seeded = [...REPORT_MATERIALS, EVENT_BRIEF];
        for (const { path, text } of seeded) {
          expect(await exec(textWriteScript(text, `/data/work/${path}`))).toEqual({
            status: 'written',
          });
        }
        const materials = await files();
        expect(diffFileSets(recorded, materials)).toEqual({
          added: seeded.map(({ path }) => path).sort(),
          removed: [],
          changed: [],
        });
        expect(materials.entries).toEqual(
          expect.arrayContaining(
            seeded.map(({ path, text }) => ({
              path,
              kind: 'file',
              size: Buffer.byteLength(text, 'utf8'),
              sha256: createHash('sha256').update(text).digest('hex'),
            })),
          ),
        );
        expect(diffFileSets(materials, await files())).toEqual({
          added: [],
          removed: [],
          changed: [],
        });
        // The data case's quarter tables, through the proofreading shell, read back by READ_XLSX.
        for (const quarter of QUARTERS) {
          const path = `/data/work/${quarter.path}`;
          expect(await exec(quarterWriteScript(quarter, path))).toEqual({ status: 'written' });
          expect(xlsxEvidence(await exec(officeXlsxReadScript(path)))).toEqual({
            status: 'parsed',
            path,
            sheets: [{ name: quarter.sheet, rows: [QUARTER_HEADER, ...quarter.rows], charts: [] }],
          });
        }
        const quarters = await files();
        expect(diffFileSets(materials, quarters)).toEqual({
          added: QUARTERS.map(({ path }) => path).sort(),
          removed: [],
          changed: [],
        });
        const [quarter] = QUARTERS;
        if (quarter === undefined) throw new Error('Missing quarter table');
        const rewrite = quarterWriteScript(quarter, `/data/work/${quarter.path}`);
        expect(await exec(rewrite)).toEqual({ status: 'exists' });
        expect(diffFileSets(quarters, await files())).toEqual({
          added: [],
          removed: [],
          changed: [],
        });
        // The files case's folder, its seven texts and the copy outside it, in seed order.
        for (const { script } of FILES_SEEDS)
          expect(await exec(script)).toEqual({ status: 'written' });
        const organized = await files();
        const sources = FILES_SOURCES.map(({ name, text }) => ({ path: `资料/${name}`, text }));
        const texts = [...sources, { path: FILES_OUTSIDE.name, text: FILES_OUTSIDE.text }];
        expect(diffFileSets(quarters, organized)).toEqual({
          added: ['资料', ...texts.map(({ path }) => path)].sort(),
          removed: [],
          changed: [],
        });
        expect(organized.entries).toEqual(
          expect.arrayContaining([
            { path: '资料', kind: 'dir' },
            ...texts.map(({ path, text }) => ({
              path,
              kind: 'file',
              size: Buffer.byteLength(text, 'utf8'),
              sha256: createHash('sha256').update(text).digest('hex'),
            })),
          ]),
        );
        // The folder and the first text again: both exist, and nothing changes.
        for (const { script } of FILES_SEEDS.slice(0, 2))
          expect(await exec(script)).toEqual({ status: 'exists' });
        expect(diffFileSets(organized, await files())).toEqual({
          added: [],
          removed: [],
          changed: [],
        });
        process.stdout.write(
          `Office presets verified: run=${lifecycle.runId} default=office-general specialists=bound skills=available\n`,
        );
        return JSON.stringify({ presets });
      } finally {
        gateway.close();
        await app.close();
        database.close();
      }
    },
  );
});
