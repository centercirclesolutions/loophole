/** Song structure in the fake: scenes and clip slots in step, duplicates, cue points, devices. */

import { describe, expect, it, vi } from 'vitest';

import { type BridgeError, sdkRejected } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import {
  assertValidSceneIndex,
  INSERT_REFUSAL_HINT,
  runCreateScene,
  runCreateTrack,
  runDuplicateScene,
  runDuplicateTrack,
  runInsertChainDevice,
  runInsertDevice,
} from '../handlers/structure.js';
import type { ChainId, ClipId, TrackId } from '../ids.js';

async function errorOf(promise: Promise<unknown>): Promise<BridgeError> {
  try {
    await promise;
  } catch (error) {
    return error as BridgeError;
  }
  throw new Error('expected a rejection');
}

function code(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

async function codeAsync(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

function trackByName(bridge: FakeLiveBridge, name: string): TrackId {
  return bridge.listTracks().find((t) => t.name === name)!.id;
}

/** [slot index, clip name or null] for every Session slot on a track. */
function slots(bridge: FakeLiveBridge, track: TrackId): [number, string | null][] {
  return bridge
    .listClips(track)
    .filter((c) => c.location === 'session')
    .map((c) => [c.sceneIndex, c.kind === 'empty' ? null : c.name]);
}

describe('assertValidSceneIndex', () => {
  it('accepts -1 through the scene count', () => {
    for (const index of [-1, 0, 2, 3]) expect(() => assertValidSceneIndex(index, 3)).not.toThrow();
  });
  it('rejects one past the count, below -1, fractions and NaN', () => {
    // 4 is the off-by-one a `>= count` slip would wrongly accept or reject at 3.
    for (const index of [4, -2, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(code(() => assertValidSceneIndex(index, 3))).toBe('BAD_INPUT');
    }
  });
});

describe('scenes and clip slots move together', () => {
  it('inserting scene 1 shifts every later slot and keeps existing clip references', async () => {
    const bridge = FakeLiveBridge.seededSession(); // Keys: Intro, Verse, Chorus; Drums: -, Verse, Chorus
    const keys = trackByName(bridge, 'Keys');
    const verse = bridge
      .listClips(keys)
      .find((c) => c.kind !== 'empty' && c.name === 'Verse Keys')!;
    const verseSlot = verse.slotId!;
    const { value: scene, index } = await runCreateScene(bridge, 1);
    expect(index).toBe(1);
    expect(scene.name).toBe('');
    expect(slots(bridge, keys)).toEqual([
      [0, 'Intro Keys'],
      [1, null],
      [2, 'Verse Keys'],
      [3, 'Chorus Keys'],
    ]);
    expect(slots(bridge, trackByName(bridge, 'Drums'))).toEqual([
      [0, null],
      [1, null],
      [2, 'Verse Beat'],
      [3, 'Chorus Beat'],
    ]);
    // The old references still point at the same clip and slot, now at scene index 2.
    expect(bridge.getClip(verse.id as ClipId)).toMatchObject({ name: 'Verse Keys', sceneIndex: 2 });
    expect(bridge.getClip(verse.id as ClipId).slotId).toBe(verseSlot);
    expect(bridge.listScenes().map((s) => s.name)).toEqual(['Intro', '', 'Verse', 'Chorus']);
    expect(bridge.transactionCount).toBe(1);
  });

  it('index -1 appends the scene and one empty slot per regular track', async () => {
    const bridge = FakeLiveBridge.seededSession();
    const { index } = await runCreateScene(bridge, -1);
    expect(index).toBe(3);
    for (const t of bridge.listTracks()) {
      expect(slots(bridge, t.id)).toHaveLength(4);
      expect(slots(bridge, t.id)[3]).toEqual([3, null]);
    }
  });

  it('refuses an index past the end with no write', async () => {
    const bridge = FakeLiveBridge.seededSession();
    expect(await codeAsync(bridge.createScene(4))).toBe('BAD_INPUT');
    expect(bridge.listScenes()).toHaveLength(3);
    expect(bridge.transactionCount).toBe(0);
  });

  it('duplicating a scene copies each clip with fresh references, after the original', async () => {
    const bridge = FakeLiveBridge.seededSession();
    const keys = trackByName(bridge, 'Keys');
    const original = bridge
      .listClips(keys)
      .find((c) => c.kind !== 'empty' && c.name === 'Verse Keys')!;
    const sceneId = bridge.listScenes()[1]!.id;
    const { value: copy, index } = await runDuplicateScene(bridge, sceneId);
    expect(index).toBe(2);
    expect(copy.id).not.toBe(sceneId);
    expect(copy.name).toBe('Verse');
    expect(slots(bridge, keys).map(([, name]) => name)).toEqual([
      'Intro Keys',
      'Verse Keys',
      'Verse Keys',
      'Chorus Keys',
    ]);
    const copied = bridge.listClips(keys).find((c) => c.kind !== 'empty' && c.sceneIndex === 2)!;
    expect(copied.id).not.toBe(original.id);
    expect(copied.slotId).not.toBe(original.slotId);
    // The copy owns its notes: editing them leaves the original alone.
    await bridge.setNotes(copied.id as ClipId, []);
    expect(bridge.getNotes(copied.id as ClipId)).toEqual([]);
    expect(bridge.getNotes(original.id as ClipId)).toHaveLength(1);
    // The empty Drums slot in the Intro stays empty, and the copied scene keeps its clip.
    expect(slots(bridge, trackByName(bridge, 'Drums')).map(([, name]) => name)).toEqual([
      null,
      'Verse Beat',
      'Verse Beat',
      'Chorus Beat',
    ]);
  });

  it('deleting a scene removes its slot on every track and stales the clips and slots in it', async () => {
    const bridge = FakeLiveBridge.seededSession();
    const keys = trackByName(bridge, 'Keys');
    const verse = bridge
      .listClips(keys)
      .find((c) => c.kind !== 'empty' && c.name === 'Verse Keys')!;
    const chorus = bridge
      .listClips(keys)
      .find((c) => c.kind !== 'empty' && c.name === 'Chorus Keys')!;
    await bridge.deleteScene(bridge.listScenes()[1]!.id);
    expect(bridge.listScenes().map((s) => s.name)).toEqual(['Intro', 'Chorus']);
    expect(slots(bridge, keys)).toEqual([
      [0, 'Intro Keys'],
      [1, 'Chorus Keys'],
    ]);
    expect(code(() => bridge.getClip(verse.id as ClipId))).toBe('STALE_REFERENCE');
    expect(await codeAsync(bridge.createMidiClip(verse.slotId!, 4))).toBe('STALE_REFERENCE');
    // A clip in a later scene is untouched and now reports the shifted scene index.
    expect(bridge.getClip(chorus.id as ClipId)).toMatchObject({
      name: 'Chorus Keys',
      sceneIndex: 1,
    });
  });

  it('refuses to delete the last remaining scene and removes nothing', async () => {
    const bridge = FakeLiveBridge.withOneMidiClip([{ pitch: 60, startTime: 0, duration: 1 }]);
    expect(bridge.listScenes()).toHaveLength(2); // the fixture's second slot gets its own scene
    await bridge.deleteScene(bridge.listScenes()[1]!.id);
    const last = bridge.listScenes()[0]!.id;
    expect(await codeAsync(bridge.deleteScene(last))).toBe('SDK_REJECTED');
    expect(bridge.listScenes()).toHaveLength(1);
    expect(bridge.getNotes(bridge.firstClipId)).toHaveLength(1);
  });

  it('renames a scene and reports the new name', async () => {
    const bridge = FakeLiveBridge.seededSession();
    const id = bridge.listScenes()[0]!.id;
    expect((await bridge.setSceneName(id, 'Opening')).name).toBe('Opening');
    expect(bridge.listScenes()[0]?.name).toBe('Opening');
    expect(bridge.listScenes()[1]?.name).toBe('Verse');
  });
});

describe('tracks: create and duplicate', () => {
  it('appends a new track unless one is selected, then places it after the selection', async () => {
    const bridge = FakeLiveBridge.seeded();
    const first = await runCreateTrack(bridge, 'midi');
    expect(first.index).toBe(3);
    bridge.selectTrack(trackByName(bridge, 'Drums'));
    const second = await runCreateTrack(bridge, 'audio');
    // Live puts it after the selected track, so the index is NOT the end of the list.
    expect(second.index).toBe(1);
    expect(bridge.listTracks()[1]?.id).toBe(second.value.id);
    bridge.selectTrack(null);
    expect((await runCreateTrack(bridge, 'midi')).index).toBe(5);
  });

  it('gives a new track one empty slot per scene and one send per return', async () => {
    const bridge = FakeLiveBridge.seededSession();
    const { value } = await runCreateTrack(bridge, 'midi');
    expect(slots(bridge, value.id)).toEqual([
      [0, null],
      [1, null],
      [2, null],
    ]);
  });

  it('duplicates a track as a deep copy with fresh references, right after the original', async () => {
    const bridge = FakeLiveBridge.seeded();
    const drums = trackByName(bridge, 'Drums');
    const device = await bridge.insertDevice(drums, 'Reverb', 0);
    const before = bridge.listClips(drums).find((c) => c.kind !== 'empty')!;
    const { value: copy, index } = await runDuplicateTrack(bridge, drums);
    expect(index).toBe(1);
    expect(copy.id).not.toBe(drums);
    expect(bridge.listTracks().map((t) => t.name)).toEqual(['Drums', 'Drums', 'Bass', 'Vocals']);
    const copiedClip = bridge.listClips(copy.id).find((c) => c.kind !== 'empty')!;
    expect(copiedClip.id).not.toBe(before.id);
    expect(copiedClip.slotId).not.toBe(before.slotId);
    expect(bridge.getNotes(copiedClip.id)).toEqual(bridge.getNotes(before.id));
    // Editing the copy's notes leaves the original alone.
    await bridge.setNotes(copiedClip.id, []);
    expect(bridge.getNotes(before.id)).toHaveLength(4);
    // Devices are copied with their own parameter references and values.
    const copiedDevice = bridge.listDevices(copy.id).find((d) => d.name === 'Reverb')!;
    expect(copiedDevice.id).not.toBe(device.id);
    const copiedParam = (await bridge.getDeviceParams(copiedDevice.id)).parameters[0]!;
    expect(copiedParam.id).not.toBe(device.parameters[0]!.id);
    await bridge.setParam(copiedParam.id, 0.9);
    expect((await bridge.getDeviceParams(device.id)).parameters[0]?.value).toBe(0.5);
    // The original track's references still resolve.
    expect(bridge.listClips(drums).some((c) => c.id === before.id)).toBe(true);
  });

  it('refuses to duplicate or delete a return or main track', async () => {
    const bridge = FakeLiveBridge.seeded();
    const overview = bridge.getSongOverview();
    for (const id of [overview.returnTracks[0]!.id, overview.mainTrack.id]) {
      expect(await codeAsync(bridge.duplicateTrack(id))).toBe('WRONG_TYPE');
      expect(await codeAsync(bridge.deleteTrack(id))).toBe('WRONG_TYPE');
    }
    expect(bridge.listTracks()).toHaveLength(3);
  });
});

describe('cue points', () => {
  it('lists by time whatever the creation order, and deleting one stales its reference', async () => {
    const bridge = FakeLiveBridge.seeded();
    const late = await bridge.createCuePoint(32);
    await bridge.createCuePoint(8);
    await bridge.createCuePoint(16);
    expect(bridge.listCuePoints().map((c) => c.time)).toEqual([8, 16, 32]);
    await bridge.deleteCuePoint(late.id);
    expect(bridge.listCuePoints().map((c) => c.time)).toEqual([8, 16]);
    expect(await codeAsync(bridge.setCuePointName(late.id, 'x'))).toBe('STALE_REFERENCE');
    expect(await codeAsync(bridge.deleteCuePoint(late.id))).toBe('STALE_REFERENCE');
    expect(bridge.getSongOverview().cuePointCount).toBe(2);
  });

  it('a name set after creation shows in the list', async () => {
    const bridge = FakeLiveBridge.seeded();
    const cue = await bridge.createCuePoint(4);
    await bridge.setCuePointName(cue.id, 'Drop');
    expect(bridge.listCuePoints()).toEqual([{ id: cue.id, time: 4, name: 'Drop' }]);
  });
});

describe('devices: delete and duplicate', () => {
  it('deletes a device, staling it and its parameters, and keeps the siblings', async () => {
    const bridge = FakeLiveBridge.seeded();
    const vocals = trackByName(bridge, 'Vocals'); // EQ Eight, Compressor
    const [eq, compressor] = bridge.listDevices(vocals);
    const eqParam = (await bridge.getDeviceParams(eq!.id)).parameters[0]!;
    await bridge.deleteDevice(eq!.id);
    expect(bridge.listDevices(vocals).map((d) => d.name)).toEqual(['Compressor']);
    expect(await codeAsync(bridge.deleteDevice(eq!.id))).toBe('STALE_REFERENCE');
    expect(await codeAsync(bridge.setParam(eqParam.id, 100))).toBe('STALE_REFERENCE');
    expect(bridge.listDevices(vocals)[0]?.id).toBe(compressor!.id);
  });

  it('duplicates a device right after the original, with copied values and its own parameters', async () => {
    const bridge = FakeLiveBridge.seeded();
    const vocals = trackByName(bridge, 'Vocals');
    const [eq] = bridge.listDevices(vocals);
    const original = (await bridge.getDeviceParams(eq!.id)).parameters[0]!;
    await bridge.setParam(original.id, 5000);
    const copy = await bridge.duplicateDevice(eq!.id);
    // Mutation guard: inserting at the end instead of after the original reorders this.
    expect(bridge.listDevices(vocals).map((d) => d.name)).toEqual([
      'EQ Eight',
      'EQ Eight',
      'Compressor',
    ]);
    expect(bridge.listDevices(vocals)[1]?.id).toBe(copy.id);
    expect(copy.id).not.toBe(eq!.id);
    const copied = (await bridge.getDeviceParams(copy.id)).parameters[0]!;
    expect(copied.value).toBe(5000);
    expect(copied.id).not.toBe(original.id);
    await bridge.setParam(copied.id, 100);
    expect((await bridge.getTrackMixer(vocals)).name).toBe('Vocals');
    expect((await bridge.getDeviceParams(eq!.id)).parameters[0]?.value).toBe(5000);
  });

  it('works on a device of a return track', async () => {
    const bridge = FakeLiveBridge.seeded();
    const ret = bridge.getSongOverview().returnTracks[0]!.id;
    const device = await bridge.insertDevice(ret, 'Reverb', 0);
    await bridge.duplicateDevice(device.id);
    expect(bridge.listDevices(ret)).toHaveLength(2);
    await bridge.deleteDevice(device.id);
    expect(bridge.listDevices(ret)).toHaveLength(1);
  });
});

describe('devices: insert into a rack chain', () => {
  /** The chains of the first rack on a track, with their device names. */
  function chainsOf(bridge: FakeLiveBridge, track: TrackId) {
    const [rack] = bridge.listDevices(track, { includeChains: true });
    return rack!.chains!.map((chain) => ({
      id: chain.id,
      devices: chain.devices.map((device) => device.name),
    }));
  }

  it('puts an effect after the Simpler on one Drum Rack pad and returns its parameters', async () => {
    const bridge = FakeLiveBridge.seeded();
    const drums = trackByName(bridge, 'Drums');
    const before = chainsOf(bridge, drums);
    const snare = before[1]!;
    const device = await runInsertChainDevice(bridge, snare.id, 'Compressor', 1);
    expect(device.parameters.map((p) => p.name)).toEqual(['Threshold']);
    const after = chainsOf(bridge, drums);
    expect(after[1]!.devices).toEqual([...snare.devices, 'Compressor']);
    // Mutation guard: the other pads are untouched.
    expect(after[0]!.devices).toEqual(before[0]!.devices);
    expect(after[2]!.devices).toEqual(before[2]!.devices);
    const [rack] = bridge.listDevices(drums, { includeChains: true });
    expect(rack!.chains![1]!.devices[1]!.id).toBe(device.id);
  });

  it('inserts at the given position inside the chain', async () => {
    const bridge = FakeLiveBridge.seeded();
    const drums = trackByName(bridge, 'Drums');
    const kick = chainsOf(bridge, drums)[0]!;
    await runInsertChainDevice(bridge, kick.id, 'Utility', 0);
    expect(chainsOf(bridge, drums)[0]!.devices).toEqual(['Utility', ...kick.devices]);
  });

  it('refuses an instrument for a chain whose rack sits on an audio track, and allows an effect', async () => {
    const { bridge, trackId } = FakeLiveBridge.withRack(
      { name: 'Audio Effect Rack', chains: [{ devices: ['Reverb'] }] },
      { kind: 'audio' },
    );
    const chain = chainsOf(bridge, trackId)[0]!;
    expect(await codeAsync(runInsertChainDevice(bridge, chain.id, 'Operator', 0))).toBe(
      'WRONG_TYPE',
    );
    expect(chainsOf(bridge, trackId)[0]!.devices).toEqual(['Reverb']);
    await runInsertChainDevice(bridge, chain.id, 'Delay', 1);
    expect(chainsOf(bridge, trackId)[0]!.devices).toEqual(['Reverb', 'Delay']);
  });

  it('refuses an index past the end of the chain before writing', async () => {
    const bridge = FakeLiveBridge.seeded();
    const drums = trackByName(bridge, 'Drums');
    const kick = chainsOf(bridge, drums)[0]!;
    expect(await codeAsync(runInsertChainDevice(bridge, kick.id, 'Reverb', 5))).toBe('BAD_INPUT');
    expect(chainsOf(bridge, drums)[0]!.devices).toEqual(kick.devices);
  });

  it('leaves an unknown device name to Live, which refuses it', async () => {
    const bridge = FakeLiveBridge.seeded();
    const kick = chainsOf(bridge, trackByName(bridge, 'Drums'))[0]!;
    expect(await codeAsync(runInsertChainDevice(bridge, kick.id, 'Not A Device', 0))).toBe(
      'SDK_REJECTED',
    );
  });

  it('passes on Live refusing a second instrument in a chain, with the known reasons', async () => {
    // Proven in Live 12.4.25b2: an Operator next to a pad's Simpler is refused.
    const bridge = FakeLiveBridge.seeded();
    const drums = trackByName(bridge, 'Drums');
    const kick = chainsOf(bridge, drums)[0]!;
    const error = await errorOf(runInsertChainDevice(bridge, kick.id, 'Operator', 1));
    expect(error.code).toBe('SDK_REJECTED');
    expect(error.message).toContain('Failed to insert device');
    expect(error.hint).toBe(INSERT_REFUSAL_HINT);
    expect(chainsOf(bridge, drums)[0]!.devices).toEqual(kick.devices);
  });

  it('explains a refused audio effect in front of the instrument, in a chain and on a track', async () => {
    // The fake does not model device order; Live's refusal is stubbed.
    const bridge = FakeLiveBridge.seeded();
    const drums = trackByName(bridge, 'Drums');
    const kick = chainsOf(bridge, drums)[0]!;
    const refusal = () => Promise.reject(sdkRejected('Failed to insert device'));
    vi.spyOn(bridge, 'insertChainDevice').mockImplementation(refusal);
    vi.spyOn(bridge, 'insertDevice').mockImplementation(refusal);
    const inChain = await errorOf(runInsertChainDevice(bridge, kick.id, 'Reverb', 0));
    expect(inChain.hint).toContain('audio effect placed before the instrument');
    const onTrack = await errorOf(runInsertDevice(bridge, drums, 'Reverb', 0));
    expect(onTrack.hint).toBe(INSERT_REFUSAL_HINT);
  });

  it('keeps the hint of any other refusal, such as an unknown device name', async () => {
    const bridge = FakeLiveBridge.seeded();
    const kick = chainsOf(bridge, trackByName(bridge, 'Drums'))[0]!;
    const error = await errorOf(runInsertChainDevice(bridge, kick.id, 'Not A Device', 0));
    expect(error.code).toBe('SDK_REJECTED');
    expect(error.hint).not.toBe(INSERT_REFUSAL_HINT);
    expect(error.hint).toContain('built-in Live device name');
  });

  it('reports a chain reference that does not resolve', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bogus = 'lhref_chn_AAAAAAAAAAAAAAAAAAAA' as ChainId;
    expect(await codeAsync(runInsertChainDevice(bridge, bogus, 'Reverb', 0))).toBe(
      'STALE_REFERENCE',
    );
  });
});
