// #845. Explicit paid opt-in on the trusted offline lane only.
import { it } from 'vitest';
import { registerCapacityCase } from './capacity-entry.ts';

await registerCapacityCase((skip) => it.skipIf(skip), process.env);
