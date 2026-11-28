/** runBatch against the FakeLiveBridge: one undo step, validate-first, rollback. */

import { describe, expect, it } from 'vitest';

import { isPlayableClip } from '../dtos.js';
import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import { runBatch, type BatchOp } from '../handlers/batch.js';
import type { LiveBridge } from '../live-bridge.js';

async function fixture() {
  const bridge = FakeLiveBridge.seeded();
  const tracks = bridge.listTracks();
  const drums = tracks[0]!.id;
  const bass = tracks[1]!;
  const clip = bridge.listClips(drums).find(isPlayableClip)!;
  const device = await bridge.insertDevice(bass.id, 'Auto Filter', 0);
  const frequency = device.parameters.find((p) => p.name === 'Frequency')!.id;
  const filterType = device.parameters.find((p) => p.name === 'Filter Type')!.id;
  return { bridge, drums, bass: bass.id, clipId: clip.id, frequency, filterType };
}

const MUTATORS = new Set([
  'setParam',
  'setTempo',
  'setTrackProps',
  'setNotes',
  'setMixer',
  'setClipProps',
  'setSceneName',
  'setCuePointName',
  'deleteClip',
]);

/**
 * A bridge that records every mutator call and every `transaction` entry, in order.
 * It lets a test prove validate-first without leaning on the fake's rollback: if any
 * validation failure was preceded or accompanied by a write, or opened a transaction,
 * the log shows it.
 */
function spyBridge(bridge: FakeLiveBridge): { spy: LiveBridge; log: string[] } {
  const log: string[] = [];
  const spy = new Proxy(bridge, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown;
      if (typeof value !== 'function') return value;
      const name = String(key);
      return (...args: unknown[]) => {
        if (MUTATORS.has(name) || name === 'transaction') log.push(name);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as LiveBridge;
  return { spy, log };
}

describe('runBatch', () => {
  it('applies five mixed ops: one grouped undo step plus one per track property written', async () => {
    const f = await fixture();
    const before = f.bridge.transactionCount;
    const ops: BatchOp[] = [
      { op: 'set_tempo', bpm: 100 },
      { op: 'set_track_props', trackId: f.bass, props: { mute: true } },
      { op: 'set_param', paramId: f.frequency, value: 800 },
      { op: 'set_param', paramId: f.filterType, label: 'Notch' },
      { op: 'set_notes', clipId: f.clipId, notes: [{ pitch: 60, startTime: 0, duration: 1 }] },
    ];
    const result = await runBatch(f.bridge, ops);
    expect(result.applied).toBe(5);
    expect(result.results.map((r) => r.op)).toEqual(ops.map((o) => o.op));
    // The two set_param edits and set_notes share the transaction's one step. set_tempo and
    // set_track_props are synchronous property writes, which the fake charges one step each
    // (only track name plus mute is proven in Live: two steps).
    expect(f.bridge.transactionCount).toBe(before + 3);
    expect(f.bridge.getSongOverview().tempo).toBe(100);
    expect((await f.bridge.getParam(f.frequency)).value).toBe(800);
    expect((await f.bridge.getParam(f.filterType)).value).toBe(3);
    expect(f.bridge.getNotes(f.clipId)).toHaveLength(1);
  });

  it('supports reset inside a batch', async () => {
    const f = await fixture();
    await f.bridge.setParam(f.frequency, 5000);
    await runBatch(f.bridge, [{ op: 'set_param', paramId: f.frequency, reset: true }]);
    expect((await f.bridge.getParam(f.frequency)).value).toBe(1200);
  });

  it('fails validation with zero undo steps and no state change', async () => {
    const f = await fixture();
    const before = f.bridge.transactionCount;
    const tempo = f.bridge.getSongOverview().tempo;
    await expect(
      runBatch(f.bridge, [
        { op: 'set_tempo', bpm: 90 },
        { op: 'set_param', paramId: f.frequency, value: 999999 },
      ]),
    ).rejects.toSatisfy((e: unknown) => isBridgeErrorOfCode(e, 'BAD_INPUT'));
    expect(f.bridge.transactionCount).toBe(before);
    expect(f.bridge.getSongOverview().tempo).toBe(tempo);
  });

  it('validates first: a failing op never opens a transaction or writes (spy, no rollback)', async () => {
    const f = await fixture();
    const cases: BatchOp[][] = [
      // valid ops ahead of an out-of-range value
      [
        { op: 'set_tempo', bpm: 90 },
        { op: 'set_track_props', trackId: f.bass, props: { mute: true } },
        { op: 'set_param', paramId: f.frequency, value: 999999 },
      ],
      // valid op ahead of an unknown label
      [
        { op: 'set_tempo', bpm: 91 },
        { op: 'set_param', paramId: f.filterType, label: 'Wobble' },
      ],
      // valid op ahead of a bad tempo
      [
        { op: 'set_param', paramId: f.frequency, value: 500 },
        { op: 'set_tempo', bpm: 5 },
      ],
    ];
    for (const ops of cases) {
      const { spy, log } = spyBridge(f.bridge);
      await expect(runBatch(spy, ops)).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, 'BAD_INPUT'),
      );
      expect(log).toEqual([]);
    }
  });

  it('opens exactly one transaction and writes only after it opens', async () => {
    const f = await fixture();
    const { spy, log } = spyBridge(f.bridge);
    await runBatch(spy, [
      { op: 'set_tempo', bpm: 95 },
      { op: 'set_param', paramId: f.frequency, value: 700 },
    ]);
    expect(log[0]).toBe('transaction');
    expect(log.filter((name) => name === 'transaction')).toHaveLength(1);
    expect(log.slice(1).sort()).toEqual(['setParam', 'setTempo']);
  });

  it('names the failing op and lists labels in the hint for an unknown label', async () => {
    const f = await fixture();
    const error = await runBatch(f.bridge, [
      { op: 'set_tempo', bpm: 90 },
      { op: 'set_param', paramId: f.filterType, label: 'Wobble' },
    ]).catch((e: unknown) => e);
    expect(String((error as Error).message)).toContain('Batch op index 1 (zero-based, set_param)');
    expect((error as { hint: string }).hint).toContain('Lowpass');
  });

  it('rejects bad tempo, empty props, bad notes and bad references before writing', async () => {
    const f = await fixture();
    const staleClip = f.bridge.listClips(f.drums).filter(isPlayableClip)[0]!.id;
    await f.bridge.deleteClip(staleClip);
    const bad: [BatchOp, string][] = [
      [{ op: 'set_tempo', bpm: 5 }, 'BAD_INPUT'],
      [{ op: 'set_track_props', trackId: f.bass, props: {} }, 'BAD_INPUT'],
      [
        {
          op: 'set_notes',
          clipId: f.clipId,
          notes: [{ pitch: Number.NaN, startTime: 0, duration: 1 }],
        },
        'BAD_INPUT',
      ],
      // A track id where a clip id belongs.
      [{ op: 'set_notes', clipId: f.bass as never, notes: [] }, 'WRONG_TYPE'],
      // A clip that was deleted after its id was handed out.
      [{ op: 'set_notes', clipId: staleClip, notes: [] }, 'STALE_REFERENCE'],
    ];
    const undoBefore = f.bridge.transactionCount;
    for (const [op, code] of bad) {
      await expect(runBatch(f.bridge, [op])).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, code as 'BAD_INPUT'),
      );
    }
    await expect(runBatch(f.bridge, [])).rejects.toSatisfy((e: unknown) =>
      isBridgeErrorOfCode(e, 'BAD_INPUT'),
    );
    expect(f.bridge.transactionCount).toBe(undoBefore);
  });

  it('fake rollback: tempo and undo count are restored when a write rejects (a fake behaviour, not a Live guarantee)', async () => {
    const f = await fixture();
    const before = f.bridge.transactionCount;
    const tempo = f.bridge.getSongOverview().tempo;
    // Validation passes, then the notes write fails at dispatch time.
    const failing = new Proxy(f.bridge, {
      get(target, key) {
        if (key === 'setNotes') return () => Promise.reject(new Error('Live refused'));
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
      },
    }) as LiveBridge;
    // Live's own rollback is unknown (Live smoke check 5); this asserts only the fake's.
    await expect(
      runBatch(failing, [
        { op: 'set_tempo', bpm: 77 },
        { op: 'set_notes', clipId: f.clipId, notes: [{ pitch: 60, startTime: 0, duration: 1 }] },
      ]),
    ).rejects.toThrow('Batch op index 1 (zero-based, set_notes): Live refused');
    expect(f.bridge.getSongOverview().tempo).toBe(tempo);
    expect(f.bridge.transactionCount).toBe(before);
  });
});
