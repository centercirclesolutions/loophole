/** Drum kit building: bridge steps on the fake and the build handler. */

import { describe, expect, it, vi } from 'vitest';

import { isBridgeErrorOfCode, sdkRejected } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import type { TrackId } from '../ids.js';
import { assertValidDrumPads, runBuildDrumKit, type DrumPadSpec } from '../handlers/drum-kit.js';

const kit = (...notes: number[]): DrumPadSpec[] =>
  notes.map((note) => ({ note, filePath: `C:\\Kit\\pad${String(note)}.wav` }));

function bass(bridge: FakeLiveBridge): TrackId {
  return bridge.listTracks().find((track) => track.name === 'Bass')!.id;
}

function code(error: unknown, expected: string): boolean {
  return isBridgeErrorOfCode(error, expected as never);
}

function newRack(bridge: FakeLiveBridge, track: TrackId) {
  return bridge.listDevices(track, { includeChains: true }).find((d) => d.type === 'drum-rack')!;
}

describe('insertChain and setChainReceivingNote on the fake', () => {
  it('adds an empty chain to a rack at an index and refuses a gap, in one undo step each', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bridge.listTracks().find((t) => t.name === 'Drums')!.id;
    const rack = bridge.listDevices(track)[0]!;
    expect(rack.chainCount).toBe(3);
    const chain = await bridge.insertChain(rack.id, 0);
    expect(chain).toMatchObject({ index: 0, devices: [] });
    expect(bridge.listDevices(track)[0]!.chainCount).toBe(4);
    expect(bridge.transactionCount).toBe(1);
    await expect(bridge.insertChain(rack.id, 9)).rejects.toSatisfy((e) => code(e, 'BAD_INPUT'));
    await expect(bridge.insertChain(rack.id, -1)).rejects.toSatisfy((e) => code(e, 'BAD_INPUT'));
    expect(bridge.transactionCount).toBe(1);
  });

  it('a device that is not a rack is WRONG_TYPE for insertChain', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bridge.listTracks().find((t) => t.name === 'Bass')!.id;
    const reverb = await bridge.insertDevice(track, 'Reverb', 0);
    await expect(bridge.insertChain(reverb.id, 0)).rejects.toSatisfy((e) => code(e, 'WRONG_TYPE'));
  });

  it('sets the receiving note, validating the range and refusing a non-drum chain', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bridge.listTracks().find((t) => t.name === 'Drums')!.id;
    const rack = bridge.listDevices(track, { includeChains: true })[0]!;
    const chainId = rack.chains![0]!.id;
    expect(await bridge.setChainReceivingNote(chainId, 60)).toMatchObject({ receivingNote: 60 });
    for (const bad of [-1, 128, 1.5]) {
      await expect(bridge.setChainReceivingNote(chainId, bad)).rejects.toSatisfy((e) =>
        code(e, 'BAD_INPUT'),
      );
    }
    const { bridge: nested } = FakeLiveBridge.withRack({ chains: [{ devices: ['Reverb'] }] });
    const instrument = nested.listDevices(nested.listTracks()[0]!.id, { includeChains: true })[0]!;
    await expect(nested.setChainReceivingNote(instrument.chains![0]!.id, 40)).rejects.toSatisfy(
      (e) => code(e, 'WRONG_TYPE'),
    );
  });
});

describe('assertValidDrumPads', () => {
  it('refuses an empty list, too many pads, duplicate notes, a bad note and a bad path', () => {
    expect(() => assertValidDrumPads([])).toThrow(/at least one/);
    expect(() =>
      assertValidDrumPads(
        Array.from({ length: 129 }, (_, i) => ({ note: i % 128, filePath: 'C:\\a.wav' })),
      ),
    ).toThrow(/128 pads/);
    expect(() => assertValidDrumPads(kit(36, 36))).toThrow(/more than one pad/);
    expect(() => assertValidDrumPads(kit(128))).toThrow(/0 to 127/);
    expect(() => assertValidDrumPads([{ note: 36, filePath: 'kick.wav' }])).toThrow(/absolute/);
    expect(() => assertValidDrumPads(kit(0, 127))).not.toThrow();
  });
});

describe('runBuildDrumKit', () => {
  it('builds a Drum Rack with one Simpler pad per pair, in note order, with the files loaded', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bass(bridge);
    const result = await runBuildDrumKit(bridge, { trackId: track, pads: kit(38, 36, 42) });
    expect(result).toMatchObject({ trackId: track, existingChainCount: 0, importedFiles: 3 });
    expect(result.pads.map((pad) => pad.note)).toEqual([36, 38, 42]);
    const rack = newRack(bridge, track);
    expect(rack.id).toBe(result.rackId);
    expect(rack.chains!.map((chain) => chain.receivingNote)).toEqual([36, 38, 42]);
    expect(rack.chains!.map((chain) => chain.devices[0]!.samplePath)).toEqual([
      '/fake-project/Samples/Imported/pad36.wav',
      '/fake-project/Samples/Imported/pad38.wav',
      '/fake-project/Samples/Imported/pad42.wav',
    ]);
    expect(rack.chains!.every((chain) => chain.devices.length === 1)).toBe(true);
    expect(result.pads.map((pad) => pad.chainId)).toEqual(rack.chains!.map((chain) => chain.id));
  });

  it('inserts the rack at the index and can skip the import', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bass(bridge);
    const before = bridge.listDevices(track).length;
    const spy = vi.spyOn(bridge, 'importIntoProject');
    await runBuildDrumKit(bridge, {
      trackId: track,
      pads: kit(36),
      index: 0,
      importIntoProject: false,
    });
    expect(spy).not.toHaveBeenCalled();
    const devices = bridge.listDevices(track, { includeChains: true });
    expect(devices).toHaveLength(before + 1);
    expect(devices[0]!.type).toBe('drum-rack');
    expect(devices[0]!.chains![0]!.devices[0]!.samplePath).toBe('C:\\Kit\\pad36.wav');
  });

  it('copies a file used by two pads once and loads the copy into both', async () => {
    const bridge = FakeLiveBridge.seeded();
    const spy = vi.spyOn(bridge, 'importIntoProject');
    await runBuildDrumKit(bridge, {
      trackId: bass(bridge),
      pads: [
        { note: 36, filePath: 'C:\\Kit\\hat.wav' },
        { note: 38, filePath: 'C:\\Kit\\hat.wav' },
      ],
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('treats two spellings of one file as one file', async () => {
    const bridge = FakeLiveBridge.seeded();
    const spy = vi.spyOn(bridge, 'importIntoProject');
    const result = await runBuildDrumKit(bridge, {
      trackId: bass(bridge),
      pads: [
        { note: 36, filePath: 'C:\\Kit\\hat.wav' },
        { note: 38, filePath: 'C:/Kit/hat.wav' },
      ],
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.importedFiles).toBe(1);
    expect(result.pads.map((pad) => pad.samplePath)).toEqual([
      '/fake-project/Samples/Imported/hat.wav',
      '/fake-project/Samples/Imported/hat.wav',
    ]);
  });

  it('changes and copies nothing for a bad pad list, a missing file or a non-MIDI track', async () => {
    const bridge = FakeLiveBridge.seeded();
    bridge.markFileMissing('C:\\Kit\\pad42.wav');
    const spy = vi.spyOn(bridge, 'importIntoProject');
    const track = bass(bridge);
    const audio = bridge.listTracks().find((t) => t.kind === 'audio')!.id;
    const overview = bridge.getSongOverview();
    const returnId = overview.returnTracks[0]!.id;
    const mainId = overview.mainTrack.id;
    const doomed = await bridge.createTrack('midi');
    await bridge.deleteTrack(doomed.id);
    spy.mockClear();
    const transactionsBefore = bridge.transactionCount;
    const attempts: [string, () => Promise<unknown>, string][] = [
      [
        'return track',
        () => runBuildDrumKit(bridge, { trackId: returnId, pads: kit(36) }),
        'WRONG_TYPE',
      ],
      [
        'main track',
        () => runBuildDrumKit(bridge, { trackId: mainId, pads: kit(36) }),
        'WRONG_TYPE',
      ],
      [
        'stale track',
        () => runBuildDrumKit(bridge, { trackId: doomed.id, pads: kit(36) }),
        'STALE_REFERENCE',
      ],
      [
        'index past the end',
        () => runBuildDrumKit(bridge, { trackId: track, pads: kit(36), index: 99 }),
        'BAD_INPUT',
      ],
      [
        'duplicate note',
        () => runBuildDrumKit(bridge, { trackId: track, pads: kit(36, 36) }),
        'BAD_INPUT',
      ],
      [
        'missing file',
        () => runBuildDrumKit(bridge, { trackId: track, pads: kit(36, 42) }),
        'BAD_INPUT',
      ],
      [
        'audio track',
        () => runBuildDrumKit(bridge, { trackId: audio, pads: kit(36) }),
        'WRONG_TYPE',
      ],
      [
        'bad index',
        () => runBuildDrumKit(bridge, { trackId: track, pads: kit(36), index: -1 }),
        'BAD_INPUT',
      ],
    ];
    for (const [label, run, expected] of attempts) {
      await expect(run(), label).rejects.toSatisfy((e) => code(e, expected));
    }
    expect(spy).not.toHaveBeenCalled();
    expect(bridge.transactionCount).toBe(transactionsBefore);
    expect(bridge.listDevices(track).some((d) => d.type === 'drum-rack')).toBe(false);
    expect(bridge.listDevices(returnId).some((d) => d.type === 'drum-rack')).toBe(false);
    expect(bridge.listDevices(mainId).some((d) => d.type === 'drum-rack')).toBe(false);
  });

  it('names where it stopped and the rack it left when Live refuses a step', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bass(bridge);
    const real = bridge.loadSample.bind(bridge);
    let calls = 0;
    vi.spyOn(bridge, 'loadSample').mockImplementation((id, path) => {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error('Live refused the sample.')) : real(id, path);
    });
    const error = await runBuildDrumKit(bridge, { trackId: track, pads: kit(36, 38, 40) }).catch(
      (e: unknown) => e,
    );
    expect(code(error, 'SDK_REJECTED')).toBe(true);
    const hint = (error as { hint: string }).hint;
    const rack = newRack(bridge, track);
    expect(hint).toContain(rack.id);
    expect(hint).toContain('note 38');
    expect(hint).toContain('1 pad(s) were completed');
    expect(rack.chains).toHaveLength(2);
    // The half-built pad is named: its chain, its note, and the empty Simpler in it.
    const half = rack.chains![1]!;
    expect(hint).toContain(half.id);
    expect(hint).toContain('receiving note 38 set');
    expect(hint).toContain(half.devices[0]!.id);
    expect((error as { message: string }).message).toBe('Live refused the sample.');
    expect((error as { subjectId?: string }).subjectId).toBe(rack.id);
  });

  it('keeps the partial-failure hint for a BridgeError too, and names a chain made without its note', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bass(bridge);
    vi.spyOn(bridge, 'setChainReceivingNote').mockRejectedValueOnce(sdkRejected('Live said no.'));
    const error = await runBuildDrumKit(bridge, { trackId: track, pads: kit(36) }).catch(
      (e: unknown) => e,
    );
    const hint = (error as { hint: string }).hint;
    expect(hint).toContain('without its receiving note');
    expect(hint).toContain(newRack(bridge, track).chains![0]!.id);
  });

  it('says how many files were already copied when an import fails', async () => {
    const bridge = FakeLiveBridge.seeded();
    const real = bridge.importIntoProject.bind(bridge);
    let calls = 0;
    vi.spyOn(bridge, 'importIntoProject').mockImplementation((path) => {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error('disk full')) : real(path);
    });
    const track = bass(bridge);
    const error = await runBuildDrumKit(bridge, { trackId: track, pads: kit(36, 38) }).catch(
      (e: unknown) => e,
    );
    expect(code(error, 'SDK_REJECTED')).toBe(true);
    expect((error as { hint: string }).hint).toContain('1 file(s) were already copied');
    expect(bridge.listDevices(track).some((d) => d.type === 'drum-rack')).toBe(false);
  });

  it('stops and names the device when Live inserts something that is not a Drum Rack', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bass(bridge);
    const real = bridge.insertDevice.bind(bridge);
    vi.spyOn(bridge, 'insertDevice').mockImplementation((id, _name, index) =>
      real(id, 'Reverb', index),
    );
    const error = await runBuildDrumKit(bridge, { trackId: track, pads: kit(36) }).catch(
      (e: unknown) => e,
    );
    expect(code(error, 'SDK_REJECTED')).toBe(true);
    const reverb = bridge.listDevices(track).find((d) => d.name === 'Reverb')!;
    expect((error as { hint: string }).hint).toContain(reverb.id);
  });

  it('appends after chains a new rack already has, and reports how many there were', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bass(bridge);
    const real = bridge.insertDevice.bind(bridge);
    vi.spyOn(bridge, 'insertDevice').mockImplementation(async (id, name, index) => {
      const info = await real(id, name, index);
      await bridge.insertChain(info.id, 0);
      await bridge.insertChain(info.id, 1);
      return info;
    });
    const result = await runBuildDrumKit(bridge, { trackId: track, pads: kit(40, 41) });
    expect(result.existingChainCount).toBe(2);
    const rack = newRack(bridge, track);
    expect(rack.chains).toHaveLength(4);
    expect(rack.chains!.slice(2).map((c) => c.receivingNote)).toEqual([40, 41]);
    expect(rack.chains!.slice(2).map((c) => c.id)).toEqual(result.pads.map((p) => p.chainId));
  });

  it('does not claim an undo count anywhere in its result', async () => {
    const bridge = FakeLiveBridge.seeded();
    const result = await runBuildDrumKit(bridge, { trackId: bass(bridge), pads: kit(36) });
    expect(JSON.stringify(result)).not.toMatch(/undo/i);
  });

  it('builds all 128 pads', async () => {
    const bridge = FakeLiveBridge.seeded();
    const result = await runBuildDrumKit(bridge, {
      trackId: bass(bridge),
      pads: Array.from({ length: 128 }, (_, note) => ({ note, filePath: 'C:\\Kit\\one.wav' })),
    });
    expect(result.pads).toHaveLength(128);
    expect(newRack(bridge, bass(bridge)).chainCount).toBe(128);
  });
});

describe('when Live refuses to import a pad file', () => {
  function refusing(...paths: string[]): FakeLiveBridge {
    const bridge = FakeLiveBridge.seeded();
    for (const path of paths) bridge.markFileUnimportable(path);
    return bridge;
  }

  it('loads that file from where it is, imports the others and says why', async () => {
    const bridge = refusing('C:\\Kit\\pad38.wav');
    const track = bass(bridge);
    const result = await runBuildDrumKit(bridge, { trackId: track, pads: kit(36, 38) });
    expect(result.importedFiles).toBe(1);
    expect(result.notImported).toContain('pad38.wav');
    expect(newRack(bridge, track).chains!.map((chain) => chain.devices[0]!.samplePath)).toEqual([
      '/fake-project/Samples/Imported/pad36.wav',
      'C:\\Kit\\pad38.wav',
    ]);
  });

  it('fails before the rack exists when the import was asked for by name', async () => {
    const bridge = refusing('C:\\Kit\\pad38.wav');
    const track = bass(bridge);
    const error = await runBuildDrumKit(bridge, {
      trackId: track,
      pads: kit(36, 38),
      importIntoProject: true,
    }).catch((e: unknown) => e);
    expect(code(error, 'SDK_REJECTED')).toBe(true);
    expect((error as { hint: string }).hint).toContain('1 file(s) were already copied');
    expect(bridge.listDevices(track).some((d) => d.type === 'drum-rack')).toBe(false);
  });
});
