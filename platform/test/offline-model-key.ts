// The offline install proof's window for the real model key. The package's Compose file publishes
// the platform port on every host interface and registration is open, so while the real key is
// configured anyone reaching that port could start an instance and read it from the instance's
// environment. The key is configured only around the proof turn, and every instance started
// with it is restarted afterwards; what stays exposed is that window, on a host whose inbound
// policy should not expose ephemeral ports (scripts/README.md § Offline lane).

export interface ModelKeyOperations {
  /** Writes the model configuration with the real or the placeholder key. */
  readonly configure: (key: 'real' | 'placeholder') => Promise<void>;
  /** Restarts the employee's instance, which then holds the placeholder key in its environment. */
  readonly restart: () => Promise<void>;
  readonly now: () => number;
}

export interface ModelKeyWindow {
  /** Configures the real key; call right before the instance start that must carry it. */
  readonly open: () => Promise<void>;
  /** Restores the placeholder key; idempotent. Call right after the turn and its read-back. */
  readonly close: () => Promise<void>;
}

export interface ModelKeyOutcome<T> {
  readonly value: T;
  /** How long the real key was configured in the platform, or null when it never was. */
  readonly realKeyMs: number | null;
}

/**
 * Runs `body` with a window it opens and closes. Whatever `body` does, the placeholder key is
 * restored and, once the real key was configured, the instance is restarted so that no running
 * container keeps it; `report` receives the configured duration first, on success and failure.
 */
export async function withRealModelKey<T>(
  operations: ModelKeyOperations,
  report: (realKeyMs: number | null) => void,
  body: (window: ModelKeyWindow) => Promise<T>,
): Promise<ModelKeyOutcome<T>> {
  let since: number | undefined;
  let realKeyMs: number | null = null;
  const window: ModelKeyWindow = {
    open: async () => {
      since = operations.now();
      await operations.configure('real');
    },
    close: async () => {
      if (since === undefined) return;
      await operations.configure('placeholder');
      realKeyMs = operations.now() - since;
      since = undefined;
    },
  };
  const opened = () => since !== undefined || realKeyMs !== null;
  let outcome: { value: T } | { error: unknown };
  try {
    outcome = { value: await body(window) };
  } catch (error) {
    outcome = { error };
  }
  const problems: unknown[] = 'error' in outcome ? [outcome.error] : [];
  const wasOpened = opened();
  await window.close().catch((error: unknown) => problems.push(error));
  report(realKeyMs);
  if (wasOpened) await operations.restart().catch((error: unknown) => problems.push(error));
  if (problems.length > 1) throw new AggregateError(problems, 'real model key window failed');
  if ('error' in outcome || problems.length > 0) throw problems[0];
  return { value: outcome.value, realKeyMs };
}
