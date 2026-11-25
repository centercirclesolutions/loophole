/** Mixer patch validation (pure) and the fake's mixer, return-track and main-track contract. */

import { describe, expect, it } from 'vitest';

import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import { mixerRangesOf, validateMixerPatch, type MixerRanges } from '../handlers/mixer.js';
import type { TrackId } from '../ids.js';

const RANGES: MixerRanges = {
  volume: { min: 0, max: 1 },
  panning: { min: -1, max: 1 },
  sends: [
    { min: 0, max: 1 },
    { min: 0, max: 1 },
  ],
};

function code(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe('validateMixerPatch', () => {
  it('accepts values on both ends of each range', () => {
    expect(() =>
      validateMixerPatch(RANGES, {
        volume: 1,
        panning: -1,
        sends: [
          { index: 0, value: 0 },
          { index: 1, value: 1 },
        ],
      }),
    ).not.toThrow();
  });

  it('rejects a value just outside a range, for volume, pan and a send', () => {
    // Mutation guard: a `<=` / `>=` slip or a missing bound on any one field fails here.
    expect(code(() => validateMixerPatch(RANGES, { volume: 1.0001 }))).toBe('BAD_INPUT');
    expect(code(() => validateMixerPatch(RANGES, { volume: -0.0001 }))).toBe('BAD_INPUT');
    expect(code(() => validateMixerPatch(RANGES, { panning: 1.01 }))).toBe('BAD_INPUT');
    expect(code(() => validateMixerPatch(RANGES, { panning: -1.01 }))).toBe('BAD_INPUT');
    expect(code(() => validateMixerPatch(RANGES, { sends: [{ index: 1, value: 2 }] }))).toBe(
      'BAD_INPUT',
    );
  });

  it('checks each send against its own range, not the first or the volume range', () => {
    const wide: MixerRanges = {
      ...RANGES,
      sends: [
        { min: 0, max: 1 },
        { min: 0, max: 4 },
      ],
    };
    expect(() => validateMixerPatch(wide, { sends: [{ index: 1, value: 3 }] })).not.toThrow();
    expect(code(() => validateMixerPatch(wide, { sends: [{ index: 0, value: 3 }] }))).toBe(
      'BAD_INPUT',
    );
  });

  it('rejects a send index equal to the send count, a negative or fractional one', () => {
    // index === length is the off-by-one that `>` instead of `>=` would let through.
    for (const index of [2, 3, -1, 0.5, Number.NaN]) {
      expect(code(() => validateMixerPatch(RANGES, { sends: [{ index, value: 0.5 }] }))).toBe(
        'BAD_INPUT',
      );
    }
  });

  it('rejects a repeated send index and an empty patch', () => {
    expect(
      code(() =>
        validateMixerPatch(RANGES, {
          sends: [
            { index: 0, value: 0.1 },
            { index: 0, value: 0.2 },
          ],
        }),
      ),
    ).toBe('BAD_INPUT');
    expect(code(() => validateMixerPatch(RANGES, {}))).toBe('BAD_INPUT');
    expect(code(() => validateMixerPatch(RANGES, { sends: [] }))).toBe('BAD_INPUT');
  });

  it('rejects non-finite numbers', () => {
    for (const volume of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(code(() => validateMixerPatch(RANGES, { volume }))).toBe('BAD_INPUT');
    }
  });

  it('any send index is rejected on a track with no sends', () => {
    const none: MixerRanges = { ...RANGES, sends: [] };
    expect(code(() => validateMixerPatch(none, { sends: [{ index: 0, value: 0 }] }))).toBe(
      'BAD_INPUT',
    );
  });
});

function refs(bridge: FakeLiveBridge): {
  regular: TrackId;
  firstReturn: TrackId;
  secondReturn: TrackId;
  main: TrackId;
} {
  const overview = bridge.getSongOverview();
  return {
    regular: overview.tracks[0]!.id,
    firstReturn: overview.returnTracks[0]!.id,
    secondReturn: overview.returnTracks[1]!.id,
    main: overview.mainTrack.id,
  };
}

describe('FakeLiveBridge mixer', () => {
  it('reports return tracks and the main track in the overview with their roles', () => {
    const bridge = FakeLiveBridge.seeded();
    const overview = bridge.getSongOverview();
    expect(overview.returnTrackCount).toBe(2);
    expect(overview.returnTracks.map((t) => [t.name, t.role])).toEqual([
      ['A-Reverb', 'return'],
      ['B-Delay', 'return'],
    ]);
    expect(overview.mainTrack).toMatchObject({ name: 'Main', role: 'main' });
    expect(overview.tracks.every((t) => t.role === 'track')).toBe(true);
    expect(bridge.findTrack('delay')).toEqual([
      expect.objectContaining({ name: 'B-Delay', role: 'return' }),
    ]);
  });

  it('names the return each send feeds, by index', async () => {
    const bridge = FakeLiveBridge.seeded();
    const ids = refs(bridge);
    const mixer = await bridge.getTrackMixer(ids.regular);
    // Mutation guard: mapping every send to returns[0] gives the wrong second entry.
    expect(mixer.sends.map((s) => [s.sendIndex, s.returnTrackName])).toEqual([
      [0, 'A-Reverb'],
      [1, 'B-Delay'],
    ]);
    expect(mixer.sends[1]?.returnTrackId).toBe(ids.secondReturn);
    expect(mixer.role).toBe('track');
  });

  it('round-trips volume, pan and sends on a regular, a return and the main track', async () => {
    const bridge = FakeLiveBridge.seeded();
    const ids = refs(bridge);
    const after = await bridge.setMixer(ids.regular, {
      volume: 0.4,
      panning: -0.5,
      sends: [
        { index: 1, value: 0.7 },
        { index: 0, value: 0.2 },
      ],
    });
    expect(after.volume.value).toBe(0.4);
    expect(after.panning.value).toBe(-0.5);
    expect(after.sends.map((s) => s.value)).toEqual([0.2, 0.7]);
    const reread = await bridge.getTrackMixer(ids.regular);
    expect(reread.sends.map((s) => s.value)).toEqual([0.2, 0.7]);
    // A write to one track leaves the others alone.
    expect((await bridge.getTrackMixer(ids.firstReturn)).volume.value).toBe(0.85);

    const ret = await bridge.setMixer(ids.secondReturn, { volume: 0.3, panning: 0.25 });
    expect(ret).toMatchObject({ role: 'return', name: 'B-Delay' });
    expect((await bridge.getTrackMixer(ids.secondReturn)).panning.value).toBe(0.25);

    const main = await bridge.setMixer(ids.main, { volume: 0.6 });
    expect(main).toMatchObject({ role: 'main', name: 'Main', sends: [] });
    expect((await bridge.getTrackMixer(ids.main)).volume.value).toBe(0.6);
  });

  it('writes nothing, and charges no undo step, when any part of the patch is invalid', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { regular } = refs(bridge);
    const before = await bridge.getTrackMixer(regular);
    for (const patch of [
      { volume: 0.1, panning: 5 },
      { volume: 0.1, sends: [{ index: 2, value: 0.5 }] },
      {
        volume: 0.1,
        sends: [
          { index: 0, value: 0.5 },
          { index: 1, value: 9 },
        ],
      },
      {
        panning: 0.5,
        sends: [
          { index: 0, value: 0.1 },
          { index: 0, value: 0.2 },
        ],
      },
    ]) {
      await expect(bridge.setMixer(regular, patch)).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, 'BAD_INPUT'),
      );
    }
    // Mutation guard: writing volume before validating the rest would change it here.
    expect(await bridge.getTrackMixer(regular)).toEqual(before);
    expect(bridge.transactionCount).toBe(0);
  });

  it('refuses a send index on the main track, which has no sends', async () => {
    const bridge = FakeLiveBridge.seeded();
    await expect(
      bridge.setMixer(refs(bridge).main, { sends: [{ index: 0, value: 0.1 }] }),
    ).rejects.toSatisfy((e: unknown) => isBridgeErrorOfCode(e, 'BAD_INPUT'));
  });

  it('lists every track: regular, then returns, then main', async () => {
    const bridge = FakeLiveBridge.seeded();
    const all = await bridge.listMixer();
    expect(all.map((m) => [m.name, m.role])).toEqual([
      ['Drums', 'track'],
      ['Bass', 'track'],
      ['Vocals', 'track'],
      ['A-Reverb', 'return'],
      ['B-Delay', 'return'],
      ['Main', 'main'],
    ]);
    expect(bridge.transactionCount).toBe(0);
  });

  it('resolves a return and a main mixer parameter through setParam', async () => {
    const bridge = FakeLiveBridge.seeded();
    const ids = refs(bridge);
    const ret = await bridge.getTrackMixer(ids.firstReturn);
    await bridge.setParam(ret.panning.id, 0.9);
    expect((await bridge.getTrackMixer(ids.firstReturn)).panning.value).toBe(0.9);
    const regular = await bridge.getTrackMixer(ids.regular);
    await bridge.setParam(regular.sends[1]!.id, 0.33);
    expect((await bridge.getTrackMixer(ids.regular)).sends[1]?.value).toBe(0.33);
    const main = await bridge.getTrackMixer(ids.main);
    await bridge.setParam(main.volume.id, 0.5);
    expect((await bridge.getTrackMixer(ids.main)).volume.value).toBe(0.5);
  });

  it('gives a new track one send per return', async () => {
    const bridge = FakeLiveBridge.seeded();
    const created = await bridge.createTrack('midi');
    expect(created.role).toBe('track');
    expect((await bridge.getTrackMixer(created.id)).sends).toHaveLength(2);
    expect(mixerRangesOf(await bridge.getTrackMixer(created.id)).sends).toHaveLength(2);
  });
});

describe('return and main tracks: regular-only operations and devices', () => {
  it('rejects clip, arrangement, render and delete operations with WRONG_TYPE', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { firstReturn, main } = refs(bridge);
    for (const id of [firstReturn, main]) {
      expect(code(() => bridge.listClips(id))).toBe('WRONG_TYPE');
      await expect(bridge.createArrangementMidiClip(id, 0, 4)).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, 'WRONG_TYPE'),
      );
      await expect(
        bridge.createArrangementAudioClip(id, { filePath: '/a.wav', startTime: 0, duration: 4 }),
      ).rejects.toSatisfy((e: unknown) => isBridgeErrorOfCode(e, 'WRONG_TYPE'));
      await expect(bridge.clearClipsInRange(id, 0, 4)).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, 'WRONG_TYPE'),
      );
      await expect(bridge.renderTrack(id, 0, 4)).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, 'WRONG_TYPE'),
      );
      await expect(bridge.deleteTrack(id)).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, 'WRONG_TYPE'),
      );
    }
    expect(bridge.transactionCount).toBe(0);
    expect(bridge.getSongOverview().returnTracks).toHaveLength(2);
  });

  it('inserts a device on a return track and addresses its parameter', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { firstReturn } = refs(bridge);
    const device = await bridge.insertDevice(firstReturn, 'Reverb', 0);
    expect(bridge.listDevices(firstReturn).map((d) => d.name)).toEqual(['Reverb']);
    await bridge.setParam(device.parameters[0]!.id, 0.9);
    expect((await bridge.getDeviceParams(device.id)).parameters[0]?.value).toBe(0.9);
    expect(await bridge.listDeviceParams(firstReturn)).toHaveLength(1);
  });

  it('renames and mutes a return track but refuses to arm it; the main track only renames', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { firstReturn, main } = refs(bridge);
    const renamed = await bridge.setTrackProps(firstReturn, {
      name: 'Space',
      mute: true,
      solo: true,
    });
    expect(renamed).toMatchObject({ role: 'return', name: 'Space', mute: true, solo: true });
    await expect(bridge.setTrackProps(firstReturn, { arm: true })).rejects.toSatisfy((e: unknown) =>
      isBridgeErrorOfCode(e, 'SDK_REJECTED'),
    );
    expect(await bridge.setTrackProps(main, { name: 'Master' })).toMatchObject({
      role: 'main',
      name: 'Master',
    });
    for (const props of [{ mute: true }, { solo: true }, { arm: true }]) {
      await expect(bridge.setTrackProps(main, props)).rejects.toSatisfy((e: unknown) =>
        isBridgeErrorOfCode(e, 'SDK_REJECTED'),
      );
    }
  });
});
