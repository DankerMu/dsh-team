import { describe, expect, it } from 'vitest';
import { withRealModelKey } from './offline-model-key.ts';
import type { ModelKeyReport, ModelKeyWindow } from './offline-model-key.ts';

// A call-recording stand-in for the platform: model configuration writes, the instance restart
// and stop, and a clock; the body replays the proof turn's order (registration, start, turn,
// read-back). `placeholderFailures` placeholder writes fail before one succeeds.
interface Failures {
  readonly configure?: 'real';
  readonly placeholderFailures?: number;
  readonly restart?: boolean;
}

function recorder(fail: Failures = {}) {
  const calls: string[] = [];
  let clock = 1_000;
  let placeholderFailures = fail.placeholderFailures ?? 0;
  const reports: ModelKeyReport[] = [];
  const refuse = (what: string) => Promise.reject(new Error(`${what} refused`));
  const operations = {
    configure: (key: 'real' | 'placeholder') => {
      calls.push(`configure ${key}`);
      clock += 5;
      if (fail.configure === key) return refuse(key);
      if (key === 'placeholder' && placeholderFailures > 0) {
        placeholderFailures -= 1;
        return refuse(key);
      }
      return Promise.resolve();
    },
    restart: () => {
      calls.push('restart');
      return fail.restart === true ? refuse('restart') : Promise.resolve();
    },
    stop: () => {
      calls.push('stop');
      return Promise.resolve();
    },
    now: () => clock,
  };
  const step = (name: string, ms = 0) => {
    calls.push(name);
    clock += ms;
  };
  const report = (window: ModelKeyReport) => {
    reports.push(window);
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
    expect(reports).toEqual([{ realKeyMs: 4_110, restoreFailed: false }]);
  });

  it('restores the placeholder and restarts the instance when the turn throws', async () => {
    const { calls, operations, step, report, reports } = recorder();

    await expect(withRealModelKey(operations, report, turn(step, true))).rejects.toThrow(
      'turn failed',
    );

    expect(calls.slice(-2)).toEqual(['configure placeholder', 'restart']);
    expect(reports).toEqual([{ realKeyMs: 4_110, restoreFailed: false }]);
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
    expect(reports).toEqual([{ realKeyMs: null, restoreFailed: false }]);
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

  it('never restarts after the restore failed for good: it stops the instance and fails', async () => {
    const { calls, operations, step, report, reports } = recorder({ placeholderFailures: 2 });

    const failure = await withRealModelKey(operations, report, turn(step)).catch(
      (error: unknown) => error,
    );

    expect(calls).toEqual([
      'register employee',
      'configure real',
      'start instance',
      'turn',
      'read back',
      'configure placeholder',
      'configure placeholder',
      'stop',
    ]);
    expect(reports).toEqual([{ realKeyMs: 4_115, restoreFailed: true }]);
    expect(failure).toMatchObject({
      message: 'real model key window failed',
      errors: [new Error('placeholder refused')],
    });
  });

  it('behaves as a success when the restore fails once and its retry succeeds', async () => {
    const { calls, operations, step, report, reports } = recorder({ placeholderFailures: 1 });

    const outcome = await withRealModelKey(operations, report, turn(step));

    expect(calls.slice(-3)).toEqual(['configure placeholder', 'configure placeholder', 'restart']);
    expect(outcome).toEqual({ value: 'proof', realKeyMs: 4_115 });
    expect(reports).toEqual([{ realKeyMs: 4_115, restoreFailed: false }]);
  });
});
