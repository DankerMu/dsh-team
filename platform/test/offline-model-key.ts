// The offline install proof's window for the real model key. The package's Compose file publishes
// the platform port on every host interface and registration is open, so while the real key is
// configured anyone reaching that port could start an instance and read it from the instance's
// environment. The key is configured only around the proof turn, and every instance started
// with it is restarted afterwards; what stays exposed is that window, on a host whose inbound
// policy should not expose ephemeral ports (scripts/README.md § Offline lane). When the
// placeholder cannot be restored, a restart would start a fresh container with the real key, so
// the instance is stopped instead and the run fails.

export interface ModelKeyOperations {
  /** Writes the model configuration with the real or the placeholder key. */
  readonly configure: (key: 'real' | 'placeholder') => Promise<void>;
  /** Restarts the employee's instance, which then holds the placeholder key in its environment. */
  readonly restart: () => Promise<void>;
  /** Stops the employee's instance and removes its container, never starting another. */
  readonly stop: () => Promise<void>;
  readonly now: () => number;
}

export interface ModelKeyWindow {
  /** Configures the real key; call right before the instance start that must carry it. */
  readonly open: () => Promise<void>;
  /**
   * Restores the placeholder key; idempotent. Call right after the turn and its read-back. A
   * failed restore leaves the window open, retried once more after the body.
   */
  readonly close: () => Promise<void>;
}

export interface ModelKeyReport {
  /** How long the real key was configured, or null when it never was; up to the last attempt. */
  readonly realKeyMs: number | null;
  /** The placeholder could not be restored: the real key is still configured. */
  readonly restoreFailed: boolean;
}

export interface ModelKeyOutcome<T> {
  readonly value: T;
  readonly realKeyMs: number | null;
}

/**
 * Runs `body` with a window it opens and closes. Whatever `body` does, the placeholder key is
 * restored and, once the real key was configured, the instance is restarted so that no running
 * container keeps it; when the restore fails for good the instance is stopped instead and the
 * window fails. `report` receives the window first, on success and failure.
 */
export async function withRealModelKey<T>(
  operations: ModelKeyOperations,
  report: (window: ModelKeyReport) => void,
  body: (window: ModelKeyWindow) => Promise<T>,
): Promise<ModelKeyOutcome<T>> {
  let since: number | undefined;
  let configured = false;
  let realKeyMs: number | null = null;
  const restore = async (opened: number | undefined) => {
    if (opened === undefined || !configured) return;
    try {
      await operations.configure('placeholder');
      configured = false;
    } finally {
      realKeyMs = operations.now() - opened;
    }
  };
  const window: ModelKeyWindow = {
    open: async () => {
      since = operations.now();
      configured = true;
      await operations.configure('real');
    },
    close: () => restore(since).catch(() => undefined),
  };
  let outcome: { value: T } | { error: unknown };
  try {
    outcome = { value: await body(window) };
  } catch (error) {
    outcome = { error };
  }
  const problems: unknown[] = 'error' in outcome ? [outcome.error] : [];
  const wasOpened = since !== undefined;
  const restoreFailed = await restore(since).then(
    () => false,
    (error: unknown) => {
      problems.push(error);
      return true;
    },
  );
  report({ realKeyMs, restoreFailed });
  if (restoreFailed) {
    await operations.stop().catch((error: unknown) => problems.push(error));
    throw new AggregateError(problems, 'real model key window failed');
  }
  if (wasOpened) await operations.restart().catch((error: unknown) => problems.push(error));
  if (problems.length > 1) throw new AggregateError(problems, 'real model key window failed');
  if ('error' in outcome || problems.length > 0) throw problems[0];
  return { value: outcome.value, realKeyMs };
}
