// M37.A product vault QA. Ports the M26 vault contract
// (compatibility/m26/vault.test.mjs) onto the installed /api/v1 project file
// endpoints: flat .txt allowlist, content checks, atomic quotas, opaque ids,
// stale-version fencing, per-route authorization and delete authority.
// File endpoints only; never touches Chat or Standard work. Synthetic data.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const MAX_FILES = 8;
const MAX_BYTES = 32_768;
const MAX_FILE_BYTES = 8_192;

export async function exerciseVault({ request, owner, member, outsider, first, second }) {
  const files = (token, id) => request(token, `projects/${id}/files`);
  const detail = (token, id) => request(token, `projects/${id}`);
  const version = async (token, id) => (await detail(token, id)).version;
  const put = (token, id, body, status = 204) => request(token, `projects/${id}/files`, status, body);
  const get = (token, id, fid) => request(token, `projects/${id}/files/${fid}`);
  const del = (token, id, fid, body, status = 204) => request(token, `projects/${id}/files/${fid}`, status, body);
  const byName = entries => Object.fromEntries(entries.map(entry => [entry.name, entry]));

  // Preconditions from the lead: both projects active and empty.
  assert.deepEqual(await files(owner, first), []);
  assert.deepEqual(await files(owner, second), []);

  // List scope and the manage flag: ownership, never a bare grant.
  const mine = await request(owner, 'projects');
  assert.ok(mine.some(p => p.id === first && p.manage === true));
  assert.ok(mine.some(p => p.id === second && p.manage === true));
  assert.ok((await request(member, 'projects')).some(p => p.id === first));
  assert.equal((await detail(member, first)).manage, false);

  // An outsider holds grants but no membership: every direct route is 404.
  assert.ok(!(await request(outsider, 'projects')).some(p => p.id === first || p.id === second));
  for (const id of [first, second]) {
    await request(outsider, `projects/${id}`, 404);
    await request(outsider, `projects/${id}/files`, 404);
    await request(outsider, `projects/${id}/files`, 404, { version: 1, name: 'x.txt', text: 'x' });
    await request(outsider, `projects/${id}/files/${randomUUID()}`, 404);
    const file = randomUUID();
    await request(outsider, `projects/${id}/files/${file}`, 404, { version: 1, confirm: file });
  }
  // Non-identifiers never reach the vault: the route refuses before effects.
  await request(owner, 'projects/not-a-uuid', 403);
  await request(owner, `projects/${first}/files/not-a-uuid`, 403);

  // Rejected names and content change nothing: no slot, no version bump.
  let v = await version(owner, first);
  const rejected = [
    ['../evil.txt', 'x'], ['sub/dir.txt', 'x'], ['sub\\dir.txt', 'x'], ['/abs.txt', 'x'],
    ['sub/link.txt', 'x'], ['no-ext', 'x'], ['a.zip', 'x'], ['archive.tar', 'x'],
    ['nul\u0000.txt', 'x'], ['zip.txt', 'PK\u0003\u0004'], ['bin.txt', 'x\u0001y'],
    ['ctrl.txt', 'a\u007fb'], ['over.txt', 'x'.repeat(MAX_FILE_BYTES + 1)],
    ['empty.txt', ''], ['surrogate.txt', '\uD800x'],
  ];
  for (const [name, text] of rejected) await put(owner, first, { version: v, name, text }, 400);
  await put(owner, first, { version: v, name: 'extra.txt', text: 'x', extra: true }, 400);
  assert.equal(await version(owner, first), v);
  assert.deepEqual(await files(owner, first), []);

  // Valid upload: metadata comes from stored bytes, not upload fields.
  await put(owner, first, { version: v, name: 'notes.txt', text: 'hello 世界' });
  v += 1;
  assert.equal(await version(owner, first), v);
  const [notes] = await files(owner, first);
  assert.deepEqual({ ...notes, id: 'file' },
    { id: 'file', name: 'notes.txt', bytes: 12, artifact: false, canDelete: true });
  assert.deepEqual(await get(owner, first, notes.id), { name: 'notes.txt', text: 'hello 世界' });
  assert.deepEqual(await get(member, first, notes.id), { name: 'notes.txt', text: 'hello 世界' });

  // Case alias and stale version are conflicts with no effect.
  await put(owner, first, { version: v, name: 'NOTES.txt', text: 'y' }, 409);
  assert.equal(await version(owner, first), v);
  await put(owner, first, { version: v - 1, name: 'stale.txt', text: 'y' }, 409);
  assert.equal(await version(owner, first), v);

  // Sequential version race on one stale version: one success, then 409.
  await put(owner, first, { version: v, name: 'race.txt', text: 'a' });
  await put(owner, first, { version: v, name: 'race2.txt', text: 'b' }, 409);
  v += 1;
  assert.equal(await version(owner, first), v);
  assert.deepEqual((await files(owner, first)).map(entry => entry.name), ['notes.txt', 'race.txt']);

  // Delete authority: uploader or managing owner; a denied delete is inert.
  await put(owner, first, { version: v, name: 'owner.txt', text: 'o' });
  v += 1;
  await put(member, first, { version: v, name: 'member.txt', text: 'm' });
  v += 1;
  const listed = byName(await files(member, first));
  assert.equal(listed['owner.txt'].canDelete, false);
  assert.equal(listed['member.txt'].canDelete, true);
  await del(member, first, listed['owner.txt'].id, { version: v, confirm: listed['owner.txt'].id }, 403);
  assert.equal(await version(owner, first), v);
  assert.ok((await files(owner, first)).some(entry => entry.name === 'owner.txt'));
  await del(owner, first, listed['member.txt'].id, { version: v, confirm: listed['member.txt'].id });
  v += 1;
  await del(member, first, listed['member.txt'].id, { version: v, confirm: listed['member.txt'].id }, 404);
  await del(owner, first, notes.id, { version: v, confirm: randomUUID() }, 400);

  // Cross-project ids are 404 on read and delete; the target is untouched.
  await put(member, first, { version: v, name: 'private.txt', text: 'secret' });
  v += 1;
  const secret = (await files(member, first)).find(entry => entry.name === 'private.txt').id;
  const w = await version(member, second);
  await request(member, `projects/${second}/files/${secret}`, 404);
  await del(member, second, secret, { version: w, confirm: secret }, 404);
  assert.equal(await version(member, second), w);
  assert.deepEqual(await files(owner, second), []);

  // Count quota: eight files, one slot freed by an authorized deletion.
  for (const entry of await files(owner, first)) {
    const current = await version(owner, first);
    await del(owner, first, entry.id, { version: current, confirm: entry.id });
  }
  v = await version(owner, first);
  for (let i = 0; i < MAX_FILES; i++) await put(owner, first, { version: v + i, name: `f${i}.txt`, text: 'a' });
  v += MAX_FILES;
  assert.equal(await version(owner, first), v);
  await put(owner, first, { version: v, name: 'f8.txt', text: 'a' }, 413);
  assert.equal(await version(owner, first), v);
  assert.equal((await files(owner, first)).length, MAX_FILES);
  const [oldest] = await files(owner, first);
  await del(owner, first, oldest.id, { version: v, confirm: oldest.id });
  v += 1;
  await put(owner, first, { version: v, name: 'f8.txt', text: 'a' });
  assert.equal((await files(owner, first)).length, MAX_FILES);

  // Byte quota: 32768 bytes per project, checked atomically with the count.
  for (const entry of await files(owner, first)) {
    const current = await version(owner, first);
    await del(owner, first, entry.id, { version: current, confirm: entry.id });
  }
  v = await version(owner, first);
  const big = 'ü'.repeat(MAX_FILE_BYTES / 2); // 8192 UTF-8 bytes each
  for (let i = 0; i < MAX_BYTES / MAX_FILE_BYTES; i++) {
    await put(owner, first, { version: v + i, name: `b${i}.txt`, text: big });
  }
  v += MAX_BYTES / MAX_FILE_BYTES;
  await put(owner, first, { version: v, name: 'b4.txt', text: 'x' }, 413);
  assert.equal(await version(owner, first), v);
  const full = await files(owner, first);
  assert.equal(full.length, MAX_BYTES / MAX_FILE_BYTES);
  assert.equal(full.reduce((total, entry) => total + entry.bytes, 0), MAX_BYTES);

  // Clean first with authorized deletions; second keeps exactly one file.
  for (const entry of await files(owner, first)) {
    const current = await version(owner, first);
    await del(owner, first, entry.id, { version: current, confirm: entry.id });
  }
  assert.deepEqual(await files(owner, first), []);
  const keep = { name: 'keep.txt', text: 'retained' };
  const w2 = await version(owner, second);
  await put(owner, second, { version: w2, ...keep });
  const [kept] = await files(owner, second);
  assert.equal(kept.name, keep.name);
  assert.equal(kept.bytes, Buffer.byteLength(keep.text));
  assert.equal(kept.artifact, false);
  assert.equal(kept.canDelete, true);
  assert.deepEqual(await get(member, second, kept.id), keep);
  console.log('Vault contract verified through the installed project file API');
  return kept.id;
}