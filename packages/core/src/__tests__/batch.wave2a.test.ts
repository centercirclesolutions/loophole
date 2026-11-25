/** The wave 2a batch ops: set_mixer, set_clip_props, rename_scene, rename_cue_point, delete_clip. */

import { describe, expect, it } from 'vitest';

import { isPlayableClip } from '../dtos.js';
import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import { runBatch, type BatchOp } from '../handlers/batch.js';
import type { LiveBridge } from '../live-bridge.js';

const MUTATORS = new Set([
  'setMixer',
  'setClipProps',
  'setNotes',
  'setSceneName',
  'setCuePointName',
  'deleteClip',
  'setTempo',
  'transaction',
]);

/** Records mutator calls and transaction entries, so validate-first needs no rollback. */
function spyBridge(bridge: FakeLiveBridge): { spy: LiveBridge; log: string[] } {
  const log: string[] = [];
  const spy = new Proxy(bridge, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (MUTATORS.has(String(key))) log.push(String(key));
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as LiveBridge;
  return { spy, log };
}

async function fixture() {
  const bridge = FakeLiveBridge.seededSession(); // Keys, Drums; scenes Intro, Verse, Chorus
  const [keys, drums] = bridge.listTracks();
  const keysClips = bridge.listClips(keys!.id).filter(isPlayableClip);
  const cue = await bridge.createCuePoint(8);
  return {
    bridge,
    keys: keys!.id,
    drums: drums!.id,
    clipA: keysClips[0]!.id,
    clipB: keysClips[1]!.id,
    scene: bridge.listScenes()[1]!.id,
    cue: cue.id,
  };
}

describe('runBatch wave 2a ops', () => {
  it('applies a mixed batch of the new ops, charging one undo step per single-property or per-call write', async () => {
    const f = await fixture();
    const before = f.bridge.transactionCount;
    const ops: BatchOp[] = [
      { op: 'set_mixer', trackId: f.keys, volume: 0.5, panning: -0.5 },
      { op: 'set_clip_props', clipId: f.clipA, props: { name: 'Hook', muted: true } },
      { op: 'rename_scene', sceneId: f.scene, name: 'Verse A' },
      { op: 'rename_cue_point', cuePointId: f.cue, name: 'Drop' },
      { op: 'delete_clip', clipId: f.clipB },
    ];
    const result = await runBatch(f.bridge, ops);
    expect(result.applied).toBe(5);
    expect(result.results.map((r) => r.op)).toEqual(ops.map((o) => o.op));
    // Proven in Live 12.4.25 for standalone calls: a mixer call is one step and a clip
    // property call is one step. The scene name and the cue point name are single
    // properties, one step each, and delete_clip is a structural write that gives the
    // transaction its one step. The in-transaction total is the fake's model, not a Live
    // measurement.
    expect(f.bridge.transactionCount).toBe(before + 1 + 1 + 1 + 1 + 1);
    const mixer = await f.bridge.getTrackMixer(f.keys);
    expect([mixer.volume.value, mixer.panning.value]).toEqual([0.5, -0.5]);
    expect(f.bridge.getClip(f.clipA)).toMatchObject({ name: 'Hook', muted: true });
    expect(f.bridge.listScenes()[1]?.name).toBe('Verse A');
    expect(f.bridge.listCuePoints()[0]?.name).toBe('Drop');
    expect(() => f.bridge.getClip(f.clipB)).toThrow();
  });

  it('returns the slot a deleted Session clip leaves behind, read before the delete', async () => {
    const f = await fixture();
    const slot = f.bridge.getClip(f.clipB).slotId;
    const result = await runBatch(f.bridge, [{ op: 'delete_clip', clipId: f.clipB }]);
    // Mutation guard: reading the slot inside run() (after the delete) would throw stale.
    expect(result.results[0]).toEqual({ op: 'delete_clip', deletedClipId: f.clipB, slotId: slot });
  });

  it('rejects every kind of bad op before any write, naming the op index', async () => {
    const f = await fixture();
    const cases: [BatchOp, string][] = [
      [{ op: 'set_mixer', trackId: f.keys, panning: 3 }, 'BAD_INPUT'],
      [{ op: 'set_mixer', trackId: f.keys, sends: [{ index: 0, value: 0.1 }] }, 'BAD_INPUT'],
      [{ op: 'set_clip_props', clipId: f.clipA, props: { color: 0x1000000 } }, 'BAD_INPUT'],
      [{ op: 'set_clip_props', clipId: f.clipA, props: {} }, 'BAD_INPUT'],
      [{ op: 'rename_scene', sceneId: f.cue as never, name: 'x' }, 'STALE_REFERENCE'],
      [{ op: 'rename_cue_point', cuePointId: f.scene as never, name: 'x' }, 'STALE_REFERENCE'],
    ];
    for (const [bad, code] of cases) {
      const { spy, log } = spyBridge(f.bridge);
      const promise = runBatch(spy, [{ op: 'set_tempo', bpm: 99 }, bad]);
      await expect(promise).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, code as never),
      );
      await expect(promise).rejects.toThrow(/Batch op index 1/);
      // Mutation guard: a validator that moved into the transaction would log writes here.
      expect(log).toEqual([]);
    }
    expect(f.bridge.getSongOverview().tempo).toBe(120);
  });

  it('rejects a clip deleted twice, and a clip both written and deleted, in one batch', async () => {
    const f = await fixture();
    const twice = runBatch(f.bridge, [
      { op: 'delete_clip', clipId: f.clipA },
      { op: 'delete_clip', clipId: f.clipA },
    ]);
    await expect(twice).rejects.toSatisfy((e: unknown) => isBridgeErrorOfCode(e, 'BAD_INPUT'));
    for (const order of [0, 1]) {
      const writes: BatchOp[] = [
        { op: 'set_clip_props', clipId: f.clipA, props: { name: 'x' } },
        { op: 'delete_clip', clipId: f.clipA },
      ];
      const { spy, log } = spyBridge(f.bridge);
      await expect(runBatch(spy, order === 0 ? writes : writes.reverse())).rejects.toSatisfy(
        (e: unknown) => isBridgeErrorOfCode(e, 'BAD_INPUT'),
      );
      expect(log).toEqual([]);
    }
    // Deleting two different clips is fine.
    await expect(
      runBatch(f.bridge, [
        { op: 'delete_clip', clipId: f.clipA },
        { op: 'delete_clip', clipId: f.clipB },
      ]),
    ).resolves.toMatchObject({ applied: 2 });
  });

  it('a stale clip or track in any new op fails validation before any write (spy, no rollback)', async () => {
    const f = await fixture();
    await f.bridge.deleteClip(f.clipA);
    await f.bridge.deleteTrack(f.drums);
    const stale: [string, BatchOp][] = [
      ['delete_clip', { op: 'delete_clip', clipId: f.clipA }],
      ['set_clip_props', { op: 'set_clip_props', clipId: f.clipA, props: { name: 'x' } }],
      ['set_notes', { op: 'set_notes', clipId: f.clipA, notes: [] }],
      ['set_mixer', { op: 'set_mixer', trackId: f.drums, volume: 0.5 }],
    ];
    for (const [label, bad] of stale) {
      const { spy, log } = spyBridge(f.bridge);
      // A valid op first: a validator that moved into the transaction would let it land.
      await expect(runBatch(spy, [{ op: 'set_tempo', bpm: 99 }, bad]), label).rejects.toSatisfy(
        (e: unknown) => isBridgeErrorOfCode(e, 'STALE_REFERENCE'),
      );
      // The fake rolls back, so only the mutator log proves nothing was attempted.
      expect(log, label).toEqual([]);
    }
    expect(f.bridge.getSongOverview().tempo).toBe(120);
  });

  it('rejects a clip both written by set_notes and deleted, in either order', async () => {
    const f = await fixture();
    const pair: BatchOp[] = [
      { op: 'set_notes', clipId: f.clipA, notes: [{ pitch: 60, startTime: 0, duration: 1 }] },
      { op: 'delete_clip', clipId: f.clipA },
    ];
    for (const ops of [pair, [...pair].reverse()]) {
      const { spy, log } = spyBridge(f.bridge);
      await expect(runBatch(spy, ops)).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, 'BAD_INPUT'),
      );
      expect(log).toEqual([]);
    }
  });

  it('a stale clip fails validation with no write', async () => {
    const f = await fixture();
    await f.bridge.deleteClip(f.clipA);
    const before = f.bridge.transactionCount;
    await expect(
      runBatch(f.bridge, [
        { op: 'rename_scene', sceneId: f.scene, name: 'ok' },
        { op: 'delete_clip', clipId: f.clipA },
      ]),
    ).rejects.toSatisfy((e: unknown) => isBridgeErrorOfCode(e, 'STALE_REFERENCE'));
    expect(f.bridge.transactionCount).toBe(before);
    expect(f.bridge.listScenes()[1]?.name).toBe('Verse');
  });
});
