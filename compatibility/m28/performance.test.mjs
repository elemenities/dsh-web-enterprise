// M28.B bounded synthetic service-quality comparison. Frozen envelope and
// thresholds: docs/verification/M28.md. The baseline M25-mode lab and the
// governed M28 lab run in sequence on one machine against the same synthetic
// local model; alice is the measured actor in both. Every figure is a local
// regression ceiling for this disposable loopback rig, never production
// capacity, queue sizing or provider token estimates. Diagnostics carry
// aggregates only: no prompts, titles, identifiers or response bodies.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { publish } from '../m25/application.mjs';
import { laboratory } from '../m25/lab.mjs';
import { prompt, signIn, terminal, stream, until } from '../m25/client.mjs';
import { managedLab } from './fixtures.mjs';

const list = '/conversations';
const SAMPLES = 3;
const CEILING = { coldHistory: 16000, workerStartup: 16000, pairedSends: 24_000, searchPage: 500, cutoff: 4000, rssMiB: 512 };
const texts = state => state.messages.map(m => m.text);
const round = value => Math.round(value * 10) / 10;
// Nearest-rank percentile; with three samples that is the maximum.
const nearestRank = (values, percentile = 0.95) =>
  [...values].sort((a, b) => a - b)[Math.ceil(percentile * values.length) - 1];
const timed = async run => {
  const start = performance.now();
  const value = await run();
  return { ms: performance.now() - start, value };
};
// maxRSS is reported in KiB on Linux; convert once to MiB.
const peakRSSMiB = () => round(process.resourceUsage().maxRSS / 1024);

// Search measures the scoped catalog queries, not native creation of 27
// extra sessions. These synthetic index rows have no worker or transcript.
function seed(db, subject, count) {
  const { tenant, user } = db.prepare('SELECT tenant,user FROM principals WHERE subject=?').get(subject);
  const insert = db.prepare(`INSERT INTO conversations(id,tenant,owner,native,store,title,changed,status)
    VALUES(?,?,?,?,?,?,?,'completed')`);
  return Array.from({ length: count }, (_, index) => {
    const id = randomUUID();
    insert.run(id, tenant, user, randomUUID(), randomUUID(), `perf needle ${index}`, index);
    return id;
  });
}

// The stalled consumer is cut off by the one-second publish drain deadline,
// exactly as in the M25 backpressure journey; the guard only bounds a bug.
async function slowConsumerSample() {
  const id = randomUUID();
  const frame = { status: 'running', cursor: 17, draft: 'in flight' };
  const ready = new PassThrough({ highWaterMark: 8 });
  const delivered = publish(ready, id, frame);
  assert.equal(ready.writableNeedDrain, true);
  assert.equal(ready.read().toString(), `id: ${id}:17\ndata: ${JSON.stringify(frame)}\n\n`);
  assert.equal(await delivered, true);
  ready.end();
  const stalled = new PassThrough({ highWaterMark: 8 });
  const guard = setTimeout(() => stalled.destroy(new Error('unbounded writer')), 3000);
  const start = performance.now();
  try {
    assert.equal(await publish(stalled, id, frame), false);
  } finally {
    clearTimeout(guard);
  }
  assert.equal(stalled.destroyed, true);
  return performance.now() - start;
}

async function measure(t, variant, open, before, after) {
  const lab = await open();
  const alice = await signIn(lab, 'alice');
  await signIn(lab, 'bob');
  if (before) await before(lab);
  const owned = seed(lab.db, 'alice', 24);
  const foreign = seed(lab.db, 'bob', 3);
  const query = '?q=' + encodeURIComponent('perf needle');
  const startup = [], cold = [], paired = [], firstPage = [], secondPage = [], cutoff = [];
  for (let sample = 0; sample < SAMPLES; sample++) {
    // Worker startup: POST accepted once the native worker is launched.
    const accepted = await timed(() => alice.api(list, 'POST', prompt(`startup ${sample}`)));
    assert.ok(accepted.value.id);
    await terminal(alice, accepted.value.id);
    startup.push(accepted.ms);

    // Cold history: a fresh worker replays the stopped volume, then stops.
    const history = await timed(() => alice.api(`${list}/${accepted.value.id}/history`));
    assert.deepEqual(texts(history.value), [`startup ${sample}`, `reply:startup ${sample}`]);
    cold.push(history.ms);

    // Paired concurrent sends, both drained through their terminals.
    const [left, right] = await Promise.all([
      timed(async () => {
        const { id } = await alice.api(list, 'POST', prompt(`pair ${sample} left`));
        await terminal(alice, id);
      }),
      timed(async () => {
        const { id } = await alice.api(list, 'POST', prompt(`pair ${sample} right`));
        await terminal(alice, id);
      }),
    ]);
    paired.push(Math.max(left.ms, right.ms));

    // Mixed title search pages: owned set only, foreign tenant never leaks.
    const page = await timed(() => alice.api(list + query));
    assert.equal(page.value.items.length, 20);
    assert.ok(page.value.next);
    assert.ok(page.value.items.every(item => !foreign.includes(item.id)), 'other tenant leaked');
    firstPage.push(page.ms);
    const rest = await timed(() => alice.api(list + query + '&cursor=' + encodeURIComponent(page.value.next)));
    assert.equal(rest.value.next, null);
    assert.equal(rest.value.items.length, 4);
    assert.deepEqual(new Set([...page.value.items, ...rest.value.items].map(item => item.id)), new Set(owned));
    assert.ok(rest.value.items.every(item => !foreign.includes(item.id)), 'other tenant leaked');
    secondPage.push(rest.ms);

    cutoff.push(await slowConsumerSample());
  }
  if (after) await after(lab);
  const report = {
    variant,
    environment: { node: process.version, platform: process.platform },
    samples: SAMPLES,
    seededConversations: owned.length + foreign.length,
    scenarios: {
      workerStartup: { samples: SAMPLES, p95Ms: round(nearestRank(startup)), maxMs: round(Math.max(...startup)) },
      coldHistory: { samples: SAMPLES, p95Ms: round(nearestRank(cold)), maxMs: round(Math.max(...cold)) },
      pairedSends: { samples: SAMPLES, p95Ms: round(nearestRank(paired)), maxMs: round(Math.max(...paired)) },
      searchFirstPage: { samples: SAMPLES, p95Ms: round(nearestRank(firstPage)), maxMs: round(Math.max(...firstPage)) },
      searchSecondPage: { samples: SAMPLES, p95Ms: round(nearestRank(secondPage)), maxMs: round(Math.max(...secondPage)) },
      slowConsumerCutoff: { samples: SAMPLES, p95Ms: round(nearestRank(cutoff)), maxMs: round(Math.max(...cutoff)) },
    },
    peakRSSMiB: peakRSSMiB(),
    note: 'local regression ceilings on a disposable loopback rig; no production capacity, queue sizing or provider token extrapolation',
  };
  t.diagnostic(JSON.stringify(report));
  assert.ok(nearestRank(startup) <= CEILING.workerStartup, 'worker startup p95');
  assert.ok(nearestRank(cold) <= CEILING.coldHistory, 'cold history p95');
  assert.ok(nearestRank(paired) <= CEILING.pairedSends, 'paired sends p95');
  assert.ok(nearestRank(firstPage) <= CEILING.searchPage && nearestRank(secondPage) <= CEILING.searchPage, 'search page p95');
  assert.ok(nearestRank(cutoff) <= CEILING.cutoff, 'slow consumer cutoff');
  assert.ok(report.peakRSSMiB <= CEILING.rssMiB, 'controller peak RSS');
}

// Governed-lab contract checks around the measurement: capability merge,
// owner-only preferences and the operations health surface.
async function governedBefore(lab) {
  const alice = await signIn(lab, 'alice');
  const admin = await signIn(lab, 'admin');
  const auditor = await signIn(lab, 'auditor');
  const south = await signIn(lab, 'southadmin');
  const caps = await alice.api('/capabilities');
  assert.deepEqual(caps.preferences, { simple: false, theme: 'system' });
  for (const key of ['administration', 'audit', 'operations']) assert.equal(caps[key], false, key);
  assert.deepEqual(await alice.api('/preferences', 'POST', { simple: true, theme: 'dark' }), { simple: true, theme: 'dark' });
  for (const [actor, flags] of [[admin, [true, true, true]], [auditor, [false, true, false]], [south, [true, true, true]]]) {
    const own = await actor.api('/capabilities');
    assert.deepEqual([own.administration, own.audit, own.operations], flags, actor.me.name);
  }
  // A held turn occupies a worker and a turn; terminal cleanup resets both.
  const { id } = await alice.api(list, 'POST', prompt('cancel'));
  const held = await admin.api('/admin/health');
  assert.ok(held.turns >= 1 && held.workers >= 1, 'held turn not visible');
  const feed = stream(await alice.raw(`${list}/${id}/events`, 'GET'));
  await until(feed, s => s.draft === 'reply:');
  await alice.api(`${list}/${id}/cancel`, 'POST', {});
  await terminal(alice, id, 'aborted');
  assert.deepEqual(await admin.api('/admin/health'), { ready: true, workers: 0, turns: 0, queued: 0, tokens: null });
}

async function governedAfter(lab) {
  const admin = await signIn(lab, 'admin');
  assert.deepEqual(await admin.api('/admin/health'), { ready: true, workers: 0, turns: 0, queued: 0, tokens: null });
}

test('bounded paired comparison: M25-mode baseline vs governed M28 lab, measured through alice', async t => {
  // Sequential phases on one machine; both labs stay disposable and loopback-only.
  await measure(t, 'baseline', () => laboratory(t));
  await measure(t, 'governed', () => managedLab(t), governedBefore, governedAfter);
});
