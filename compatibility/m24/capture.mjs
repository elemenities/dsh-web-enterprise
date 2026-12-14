import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { sandbox } from './sandbox.mjs';
import { completed } from './sdk.mjs';

// Export the actual native store only after both launches have stopped. The
// migration reader gets cold persistence records, not the live notification feed.
export async function capture(t, destination) {
  const store = sandbox(t);
  const first = await store.launch();
  await first.call('create', { preset: 'chat' });
  const messageId = randomUUID();
  await first.call('prompt', { messageId, text: 'migration' });
  await first.call('flush');
  await first.stop();
  const cold = await store.launch();
  const events = [];
  let header;
  for (;;) {
    const page = await cold.call('page', { offset: events.length, limit: 16 });
    header ??= page.header;
    assert.deepEqual(page.header, header);
    events.push(...page.events);
    if (page.events.length < 16) break;
  }
  await cold.stop();
  assert.equal(header.id, store.session);
  completed(events, messageId, 'migration');
  if (destination) {
    store.snapshot(destination);
    const files = globSync(join(destination, 'dsh/sessions/*', store.session, 'session.v4.jsonl.zstd'));
    assert.equal(files.length, 1);
    const [firstLine, ...body] = zstdDecompressSync(readFileSync(files[0])).toString().trimEnd().split('\n').map(JSON.parse);
    assert.deepEqual(firstLine, { type: 'session', ...header });
    assert.deepEqual(body, events);
  }
  return { session: store.session, header, events };
}
