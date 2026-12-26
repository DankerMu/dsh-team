// Independent example outputs for the process and parent-lane test boundaries.
export function result(args: readonly string[]) {
  const crash = args.includes('--crash');
  const shared = args.includes('--admission');
  const row = (target: number) => ({
    target,
    full: 0,
    running: target,
    peakTasks: target,
    completedTasks: target,
    onlineDocuments: target,
    limits: { maxRunningInstances: 60, memoryMiB: 4096, cpuCores: 2 },
    readyMs: { min: 1, median: 1, max: 1 },
    resources: {
      cpuPercent: 25,
      memoryBytes: 6000,
      memoryUsedBytes: 4000,
      diskBytes: 30000,
      diskUsedBytes: 12000,
    },
  });
  return {
    complete: true,
    firstFull: shared ? 3 : null,
    recommendedLimit: shared ? null : 3,
    levels: shared ? [] : crash ? [row(3)] : [row(1), row(2), row(3)],
    cleanup: { pending: [], removed: crash || shared ? 3 : 6, limitRestored: true },
    ...(crash
      ? {
          crash: {
            dockerBefore: 'running',
            dockerAfter: 'exited',
            platformAfter: 'running',
            peers: [true, true],
            restart: 'starting',
            ready: true,
            fileRestored: true,
            sessionRestored: true,
          },
        }
      : {}),
    ...(shared
      ? {
          admission: {
            mode: 'shared',
            originalLimit: 60,
            limit: 2,
            appliedLimit: 2,
            attempt: 3,
            status: 'full',
            httpStatus: null,
            outcome: 'full',
            message: '当前使用人数已满，请稍后再试',
            messageSource: 'wait-bundle',
            incumbents: [true, true],
            keepalive: { rounds: 0, failedIndex: null },
          },
        }
      : {}),
  };
}

export function samples() {
  return ['levels', 'crash', 'shared'].map((mode) => {
    const n = mode === 'levels' ? 6 : 3;
    return {
      mode,
      driver: 'platform-image',
      realKeyMs: mode === 'shared' ? null : 1000,
      result: result(mode === 'levels' ? [] : [mode === 'crash' ? '--crash' : '--admission']),
      verified: {
        accountsAbsent: n,
        containersAbsent: n,
        volumesAbsent: n * 2,
        networksAbsent: n,
        limitRestored: true,
      },
    };
  });
}
