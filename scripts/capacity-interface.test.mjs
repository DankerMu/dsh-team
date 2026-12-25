import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { exchange, parseCapacity, readCredentials, timing } from './capacity.mjs';
const args = (path, levels = '1') => ['--levels', levels, '--record', path];
const ADMIN = 'admin@example.test';
it('rejects invalid levels, duplicate options, credential inputs and unsafe file arguments', () => {
  for (const levels of [
    '0',
    '-1',
    '01',
    '3.0',
    '2,2',
    '2,1',
    '1,,3',
    '1,',
    '',
    '9007199254740992',
  ]) {
    expect(() => parseCapacity(args('record', levels))).toThrow();
  }
  for (const invalid of [
    [],
    ['cleanup'],
    ['cleanup', '-x'],
    args(''),
    args('  '),
    args('.'),
    args('here/'),
    [...args('r'), '--levels', '2'],
    [...args('r'), '--record', 'r'],
    [...args('r'), '--password', 'rejected'],
  ]) {
    expect(() => parseCapacity(invalid)).toThrow();
  }
  expect(parseCapacity(args('record', '1,2,3')).levels).toEqual([1, 2, 3]);
});

it('the documented pnpm wrapper never repeats rejected values and refuses redirected input', () => {
  const marker = randomUUID();
  for (const argv of [[...args('file'), '--unknown', marker], args('file')]) {
    const result = spawnSync('pnpm', ['--silent', 'capacity', ...argv], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(marker);
    expect(JSON.parse(result.stdout)).toMatchObject({ complete: false });
  }
}, 15000);

it('computes readiness only for observed samples, including an even sample count', () => {
  expect(timing([])).toBeNull();
  expect(timing([11, 2, 1])).toEqual({ min: 1, median: 2, max: 11 });
  expect(timing([1, 5, 4, 12])).toEqual({ min: 1, median: 4.5, max: 12 });
});
it('never follows a redirect across the real HTTP/Unix socket boundary', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-capacity-http-'));
  const socketPath = join(dir, 'sock');
  const visits = [];
  const server = createServer((req, res) => {
    visits.push(req.url);
    res.writeHead(302, { location: '/other' });
    res.end('redirect');
  });
  server.listen(socketPath);
  await once(server, 'listening');
  try {
    const response = await exchange({ socketPath, path: '/local', method: 'POST' }, 'probe');
    expect(response).toMatchObject({ status: 302, body: 'redirect' });
    expect(visits).toEqual(['/local']);
  } finally {
    server.close();
    await once(server, 'close');
    rmSync(dir, { recursive: true, force: true });
  }
});

it('preserves pasted lines without revealing them and restores the input when output fails', async () => {
  const input = new PassThrough(),
    output = new PassThrough();
  const secret = randomUUID();
  input.isTTY = output.isTTY = true;
  input.setRawMode = (x) => {
    input.isRaw = x;
  };
  const signal = new AbortController().signal;
  const pending = readCredentials(input, output, signal);
  input.write(ADMIN + '\r' + secret + '\r');
  expect((await pending).password === secret).toBe(true);
  expect(input.isRaw).toBe(false);
  expect(output.read().toString()).not.toContain(secret);
  const failed = readCredentials(input, output, signal);
  output.emit('error', new Error('closed'));
  await expect(failed).rejects.toThrow();
  expect(input.isRaw).toBe(false);
});

it('sends login, cookie and collaboration traffic directly despite a working environment proxy', async () => {
  const received = [],
    proxied = [];
  const listen = async (visits) => {
    const server = createServer((req, res) => {
      visits.push(new URL(req.url, 'http://localhost').pathname);
      req.resume();
      res.end('ok');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server;
  };
  const destination = await listen(received);
  const proxy = await listen(proxied);
  const port = destination.address().port;
  const harness = `
    import {get} from 'node:http';
    import {randomUUID} from 'node:crypto';
    import {exchange} from './scripts/capacity.mjs';
    const options={hostname:'127.0.0.1',port:${port}};
    await new Promise((resolve,reject)=>get({...options,path:'/control'},response=>{
      response.resume();response.on('end',resolve);
    }).on('error',reject));
    const marker=randomUUID();
    await exchange({...options,path:'/_platform/api/login',method:'POST'},marker);
    const headers={cookie:'probe='+marker};
    await exchange({...options,path:'/_platform/api/admin/users',headers});
    await exchange({...options,path:'/sidebar/onlyoffice/ds/doc/probe/c/',method:'POST',headers},marker);
  `;
  try {
    await promisify(execFile)(
      process.execPath,
      ['--use-env-proxy', '--input-type=module', '-e', harness],
      { env: { HTTP_PROXY: 'http://127.0.0.1:' + proxy.address().port, NO_PROXY: '' } },
    );
    expect({ proxied, received }).toEqual({
      proxied: ['/control'],
      received: [
        '/_platform/api/login',
        '/_platform/api/admin/users',
        '/sidebar/onlyoffice/ds/doc/probe/c/',
      ],
    });
  } finally {
    for (const server of [proxy, destination]) {
      server.close();
      await once(server, 'close');
    }
  }
});
