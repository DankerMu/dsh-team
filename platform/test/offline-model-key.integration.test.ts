import { describe, expect, it } from 'vitest';
import { withRealModelKey } from './offline-model-key.ts';
import type { ModelKeyWindow } from './offline-model-key.ts';

// A call-recording stand-in for the platform: model configuration writes, the instance restart
// and a clock; the body replays the proof turn's order (registration, start, turn, read-back).
function recorder(fail: { configure?: 'real' | 'placeholder'; restart?: boolean } = {}) {
  const calls: string[] = [];
  let clock = 1_000;
  const reports: (number | null)[] = [];
  const operations = {
    configure: (key: 'real' | 'placeholder') => {
      calls.push(`configure ${key}`);
      clock += 5;
      return fail.configure === key
        ? Promise.reject(new Error(`${key} refused`))
        : Promise.resolve();
    },
    restart: () => {
      calls.push('restart');
      return fail.restart === true
        ? Promise.reject(new Error('restart refused'))
        : Promise.resolve();
    },
    now: () => clock,
  };
  const step = (name: string, ms = 0) => {
    calls.push(name);
    clock += ms;
  };
  const report = (ms: number | null) => {
    reports.push(ms);
  };
  return { calls, operations, step, report, reports };
}

const turn =
  (step: (name: string, ms?: number) => void, throws = false) =>
  async (window: ModelKeyWindow) => {
    step('register employee');
    await window.open();
    step('start instance', 100);
    try {
      step('turn', 4_000);
      if (throws) throw new Error('turn failed');
      step('read back');
    } finally {
      await window.close();
    }
    return 'proof';
  };

describe('the real model key window', () => {
  it('writes the key after registration and right before the start, and restores it after the read-back', async () => {
    const { calls, operations, step, report, reports } = recorder();

    const outcome = await withRealModelKey(operations, report, turn(step));

    expect(calls).toEqual([
      'register employee',
      'configure real',
      'start instance',
      'turn',
      'read back',
      'configure placeholder',
      'restart',
    ]);
    expect(outcome).toEqual({ value: 'proof', realKeyMs: 4_110 });
    expect(reports).toEqual([4_110]);
  });

  it('restores the placeholder and restarts the instance when the turn throws', async () => {
    const { calls, operations, step, report, reports } = recorder();

    await expect(withRealModelKey(operations, report, turn(step, true))).rejects.toThrow(
      'turn failed',
    );

    expect(calls.slice(-2)).toEqual(['configure placeholder', 'restart']);
    expect(reports).toEqual([4_110]);
  });

  it('restores and restarts when the body throws before its own close', async () => {
    const { calls, operations, step, report } = recorder();
    const body = async (window: ModelKeyWindow) => {
      await window.open();
      step('start instance');
      throw new Error('capture lost the start race');
    };

    await expect(withRealModelKey(operations, report, body)).rejects.toThrow(
      'capture lost the start race',
    );

    expect(calls).toEqual(['configure real', 'start instance', 'configure placeholder', 'restart']);
  });

  it('restores the placeholder when writing the real key itself fails', async () => {
    const { calls, operations, step, report } = recorder({ configure: 'real' });

    await expect(withRealModelKey(operations, report, turn(step))).rejects.toThrow('real refused');

    expect(calls).toEqual([
      'register employee',
      'configure real',
      'configure placeholder',
      'restart',
    ]);
  });

  it('touches nothing when the window never opened', async () => {
    const { calls, operations, report, reports } = recorder();

    await expect(
      withRealModelKey(operations, report, () => Promise.reject(new Error('no employee'))),
    ).rejects.toThrow('no employee');

    expect(calls).toEqual([]);
    expect(reports).toEqual([null]);
  });

  it('fails with every error when the restore or the restart fails after a failed turn', async () => {
    const { operations, step, report } = recorder({ restart: true });

    await expect(withRealModelKey(operations, report, turn(step, true))).rejects.toMatchObject({
      message: 'real model key window failed',
      errors: [new Error('turn failed'), new Error('restart refused')],
    });
  });

  it('fails a successful turn whose restart fails', async () => {
    const { operations, step, report } = recorder({ restart: true });

    await expect(withRealModelKey(operations, report, turn(step))).rejects.toThrow(
      'restart refused',
    );
  });
});
