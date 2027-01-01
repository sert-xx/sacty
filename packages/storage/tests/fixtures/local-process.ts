import { setTimeout } from 'node:timers/promises';

import { openStore } from '../../src/index.js';
import { sampleDraft } from '../support.js';

// Started by local.test.ts as a separate process, with the directory and the role.
const [, , directory, role] = process.argv;
const store = await openStore({ driver: 'sqlite', directory });
const id = String(process.pid);

if (role === 'create') {
  await store.save(sampleDraft(id, { key: 'same' }), { kind: 'created', detail: '' });
} else {
  await store.withLease(new AbortController().signal, async () => {
    const source = { name: 'source', data: Buffer.from('保存済み') };
    await store.save(sampleDraft(id, { state: 'running' }), { kind: 'created', detail: '' }, [source]);
    process.send?.(id);
    // The test kills this process. The limit applies if the test itself was interrupted.
    await setTimeout(60_000);
  });
}
await store.close();
