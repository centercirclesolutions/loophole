/**
 * Regression-run fixes (Live 12.4.25): Live refuses to duplicate an instrument and refuses
 * a second instrument on a MIDI track. The fake refuses the same way; the handlers refuse
 * first, with a clear message and before any file copy.
 */

import { describe, expect, it, vi } from 'vitest';

import { runBuildDrumKit } from '../handlers/drum-kit.js';
import { runLoadSample } from '../handlers/samples.js';
import { runDuplicateDevice, runInsertDevice } from '../handlers/structure.js';
import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import type { TrackId } from '../ids.js';
import { isInstrumentDevice } from '../transforms/instruments.js';

const WAV = 'C:\\Samples\\snare.wav';

function track(bridge: FakeLiveBridge, name: string): TrackId {
  return bridge.listTracks().find((t) => t.name === name)!.id;
}

/** The seeded Bass track: MIDI, no devices. */
function bareMidi(bridge: FakeLiveBridge): TrackId {
  return track(bridge, 'Bass');
}

/** Put an Operator on Bass, so the track already has an instrument. */
async function withOperator(bridge: FakeLiveBridge): Promise<TrackId> {
  const id = bareMidi(bridge);
  await bridge.insertDevice(id, 'Operator', 0);
  return id;
}

async function rejection(promise: Promise<unknown>): Promise<{ code: string; text: string }> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!isBridgeErrorOfCode(error, 'BAD_INPUT') && !isBridgeErrorOfCode(error, 'SDK_REJECTED')) {
    throw new Error(`unexpected outcome: ${String(error)}`);
  }
  const e = error as { code: string; message: string; hint?: string };
  return { code: e.code, text: `${e.message} ${e.hint ?? ''}` };
}

describe('the fake behaves like Live', () => {
  it('refuses to duplicate an instrument, a Drum Rack and an Instrument Rack, but not an effect', async () => {
    const bridge = FakeLiveBridge.seeded();
    const operator = bridge.listDevices(await withOperator(bridge))[0]!;
    const steps = bridge.transactionCount;
    const drumRack = bridge.listDevices(track(bridge, 'Drums'))[0]!;
    for (const id of [operator.id, drumRack.id]) {
      const failure = await rejection(bridge.duplicateDevice(id));
      expect(failure).toMatchObject({ code: 'SDK_REJECTED' });
      expect(failure.text).toContain('Failed to duplicate device');
    }
    expect(bridge.transactionCount).toBe(steps);
    const reverb = await bridge.insertDevice(track(bridge, 'Vocals'), 'Reverb', 0);
    await expect(bridge.duplicateDevice(reverb.id)).resolves.toMatchObject({ name: 'Reverb' });
  });

  it('refuses a second instrument on a track, and an instrument beside a rack holding one', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = await withOperator(bridge);
    for (const name of ['Simpler', 'Drum Rack', 'Operator']) {
      const failure = await rejection(bridge.insertDevice(bass, name, 0));
      expect(failure).toMatchObject({ code: 'SDK_REJECTED' });
      expect(failure.text).toContain('Failed to insert device');
    }
    await expect(bridge.insertDevice(bass, 'Reverb', 1)).resolves.toMatchObject({
      name: 'Reverb',
    });
    // An Audio Effect Rack that holds a Simpler counts as holding an instrument.
    const { bridge: nested, trackId } = FakeLiveBridge.withRack({
      name: 'My Rack',
      chains: [{ devices: ['Simpler'] }],
    });
    await expect(rejection(nested.insertDevice(trackId, 'Simpler', 0))).resolves.toMatchObject({
      code: 'SDK_REJECTED',
    });
  });

  it('refuses a sample for a file the host cannot load, leaving the empty Simpler', async () => {
    const bridge = FakeLiveBridge.seeded();
    const id = bareMidi(bridge);
    bridge.markFileUnloadable(WAV);
    const simpler = await bridge.insertDevice(id, 'Simpler', 0);
    await expect(rejection(bridge.loadSample(simpler.id, WAV))).resolves.toMatchObject({
      code: 'SDK_REJECTED',
    });
    expect(bridge.listDevices(id)[0]).toMatchObject({ type: 'simpler', samplePath: null });
  });
});

describe('runDuplicateDevice', () => {
  it('refuses an instrument and a Drum Rack up front, with no write', async () => {
    const bridge = FakeLiveBridge.seeded();
    await withOperator(bridge);
    const steps = bridge.transactionCount;
    const spy = vi.spyOn(bridge, 'duplicateDevice');
    for (const t of ['Bass', 'Drums']) {
      const device = bridge.listDevices(track(bridge, t))[0]!;
      const failure = await rejection(runDuplicateDevice(bridge, device.id));
      expect(failure.code).toBe('BAD_INPUT');
      expect(failure.text).toContain('live_duplicate_track');
      expect(failure.text).toContain('cannot duplicate an instrument');
    }
    expect(spy).not.toHaveBeenCalled();
    expect(bridge.transactionCount).toBe(steps);
  });

  it('refuses a Simpler inside a drum chain, allows an effect and an effect rack', async () => {
    const bridge = FakeLiveBridge.seeded();
    const chain = bridge.listDevices(track(bridge, 'Drums'), { includeChains: true })[0]!
      .chains![0]!;
    await expect(
      rejection(runDuplicateDevice(bridge, chain.devices[0]!.id)),
    ).resolves.toMatchObject({ code: 'BAD_INPUT' });
    const reverb = await bridge.insertChainDevice(chain.id, 'Reverb', 1);
    const copy = await runDuplicateDevice(bridge, reverb.id);
    expect(copy.name).toBe('Reverb');
    const vocals = track(bridge, 'Vocals');
    const rack = await bridge.insertDevice(vocals, 'Audio Effect Rack', 0);
    await expect(runDuplicateDevice(bridge, rack.id)).resolves.toMatchObject({
      name: 'Audio Effect Rack',
    });
  });
});

describe('runInsertDevice', () => {
  it('refuses an instrument on a track that has one, naming it, and writes nothing', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = await withOperator(bridge);
    const steps = bridge.transactionCount;
    const spy = vi.spyOn(bridge, 'insertDevice');
    const operator = bridge.listDevices(bass)[0]!;
    const failure = await rejection(runInsertDevice(bridge, bass, 'Simpler', 0));
    expect(failure.code).toBe('BAD_INPUT');
    expect(failure.text).toContain('Operator');
    expect(failure.text).toContain(operator.id);
    expect(failure.text).toContain('live_create_track');
    expect(spy).not.toHaveBeenCalled();
    expect(bridge.transactionCount).toBe(steps);
    // An effect still goes in.
    await expect(runInsertDevice(bridge, bass, 'Reverb', 1)).resolves.toMatchObject({
      name: 'Reverb',
    });
    // So does an instrument on a track with none, once.
    const vocalsLike = await bridge.createTrack('midi');
    await expect(runInsertDevice(bridge, vocalsLike.id, 'Operator', 0)).resolves.toBeDefined();
    await expect(
      rejection(runInsertDevice(bridge, vocalsLike.id, 'Wavetable', 0)),
    ).resolves.toMatchObject({ code: 'BAD_INPUT' });
  });

  it('recognises an instrument inside a renamed rack, via its chains', async () => {
    const { bridge, trackId } = FakeLiveBridge.withRack({
      name: 'My Rack',
      chains: [{ devices: ['Simpler'] }],
    });
    await expect(rejection(runInsertDevice(bridge, trackId, 'Operator', 0))).resolves.toMatchObject(
      { code: 'BAD_INPUT' },
    );
  });
});

describe('runBuildDrumKit and runLoadSample on a track that has an instrument', () => {
  it('a second kit on the same track is refused before any copy, naming the first Drum Rack', async () => {
    const bridge = FakeLiveBridge.seeded();
    const id = bareMidi(bridge);
    const pads = [{ note: 36, filePath: WAV }];
    const first = await runBuildDrumKit(bridge, { trackId: id, pads });
    const steps = bridge.transactionCount;
    const spy = vi.spyOn(bridge, 'importIntoProject');
    const failure = await rejection(runBuildDrumKit(bridge, { trackId: id, pads }));
    expect(failure.code).toBe('BAD_INPUT');
    expect(failure.text).toContain('Drum Rack');
    expect(failure.text).toContain(first.rackId);
    expect(failure.text).toContain('new MIDI track');
    expect(spy).not.toHaveBeenCalled();
    expect(bridge.transactionCount).toBe(steps);
  });

  it('the seeded Drums and Bass tracks refuse a kit', async () => {
    const bridge = FakeLiveBridge.seeded();
    await withOperator(bridge);
    const steps = bridge.transactionCount;
    for (const name of ['Drums', 'Bass']) {
      await expect(
        rejection(
          runBuildDrumKit(bridge, {
            trackId: track(bridge, name),
            pads: [{ note: 36, filePath: WAV }],
          }),
        ),
      ).resolves.toMatchObject({ code: 'BAD_INPUT' });
    }
    expect(bridge.transactionCount).toBe(steps);
  });

  it('live_load_sample with trackId is refused before the copy and points at the existing Simpler', async () => {
    const bridge = FakeLiveBridge.seeded();
    const id = bareMidi(bridge);
    const existing = await runLoadSample(bridge, { filePath: WAV, trackId: id });
    const steps = bridge.transactionCount;
    const spy = vi.spyOn(bridge, 'importIntoProject');
    const failure = await rejection(runLoadSample(bridge, { filePath: WAV, trackId: id }));
    expect(failure.code).toBe('BAD_INPUT');
    expect(failure.text).toContain(existing.device.id);
    expect(failure.text).toContain('live_load_sample with deviceId');
    expect(spy).not.toHaveBeenCalled();
    expect(bridge.transactionCount).toBe(steps);
    // An Operator track gets the new-track suggestion instead.
    const operatorTrack = track(bridge, 'Drums'); // holds a Drum Rack
    const other = await rejection(runLoadSample(bridge, { filePath: WAV, trackId: operatorTrack }));
    expect(other.text).toContain('live_create_track');
    expect(other.text).not.toContain('live_load_sample with deviceId');
  });
});

describe('isInstrumentDevice', () => {
  it('classifies by type, name and chain contents', () => {
    const leaf = { name: 'x', type: 'device' as const };
    expect(isInstrumentDevice({ name: 'Reverb', type: 'device' })).toBe(false);
    expect(isInstrumentDevice({ name: 'Audio Effect Rack', type: 'rack', chains: [] })).toBe(false);
    expect(isInstrumentDevice({ name: 'Anything', type: 'simpler' })).toBe(true);
    expect(isInstrumentDevice({ name: 'Anything', type: 'drum-rack' })).toBe(true);
    expect(isInstrumentDevice({ name: 'Operator', type: 'device' })).toBe(true);
    expect(isInstrumentDevice({ name: 'Instrument Rack', type: 'rack' })).toBe(true);
    expect(
      isInstrumentDevice({
        name: 'Mine',
        type: 'rack',
        chains: [{ devices: [leaf, { name: 'Wavetable', type: 'device' }] }],
      }),
    ).toBe(true);
    expect(isInstrumentDevice({ name: 'Mine', type: 'rack', chains: [{ devices: [leaf] }] })).toBe(
      false,
    );
    // A plug-in is unknown to the SDK and not classified as an instrument.
    expect(isInstrumentDevice({ name: 'Serum', type: 'device' })).toBe(false);
  });
});
