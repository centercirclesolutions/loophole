/**
 * Every audio and sample tool checks its target before the file is copied into the project.
 * The copy is the one step undo cannot remove, so each refusal below must leave the import
 * spy untouched and the undo count where it was.
 */

import { describe, expect, it, vi } from 'vitest';

import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import { runCreateArrangementAudioClip, runCreateSessionAudioClip } from '../handlers/audio.js';
import { runLoadSample } from '../handlers/samples.js';
import type { ClipSlotId, TrackId } from '../ids.js';

const WAV = 'C:\\Samples\\kick.wav';

function code(error: unknown, expected: string): boolean {
  return isBridgeErrorOfCode(error, expected as never);
}

function setup() {
  const bridge = FakeLiveBridge.seeded();
  const overview = bridge.getSongOverview();
  const audio = bridge.listTracks().find((t) => t.kind === 'audio')!.id;
  const midi = bridge.listTracks().find((t) => t.name === 'Bass')!.id;
  return {
    bridge,
    audio,
    midi,
    returnId: overview.returnTracks[0]!.id,
    mainId: overview.mainTrack.id,
    emptyAudioSlot: bridge.listClips(audio).find((c) => c.kind === 'empty')!.id,
    emptyMidiSlot: bridge.listClips(midi).find((c) => c.kind === 'empty')!.id,
    spy: vi.spyOn(bridge, 'importIntoProject'),
  };
}

async function staleTrack(bridge: FakeLiveBridge): Promise<{ id: TrackId; slot: ClipSlotId }> {
  const track = await bridge.createTrack('audio');
  const slot = bridge.listClips(track.id).find((c) => c.kind === 'empty')!.id;
  await bridge.deleteTrack(track.id);
  return { id: track.id, slot };
}

describe('Session audio clip refuses before the copy', () => {
  it('a MIDI slot, an occupied slot, a stale slot and a missing file', async () => {
    const t = setup();
    const stale = await staleTrack(t.bridge);
    await t.bridge.createSessionAudioClip(t.emptyAudioSlot, { filePath: WAV });
    t.bridge.markFileMissing('C:\\Samples\\gone.wav');
    const steps = t.bridge.transactionCount;
    const cases: [string, () => Promise<unknown>, string][] = [
      [
        'midi slot',
        () => runCreateSessionAudioClip(t.bridge, { slotId: t.emptyMidiSlot, filePath: WAV }),
        'WRONG_TYPE',
      ],
      [
        'occupied',
        () => runCreateSessionAudioClip(t.bridge, { slotId: t.emptyAudioSlot, filePath: WAV }),
        'SDK_REJECTED',
      ],
      [
        'stale',
        () => runCreateSessionAudioClip(t.bridge, { slotId: stale.slot, filePath: WAV }),
        'STALE_REFERENCE',
      ],
      [
        'missing file',
        () =>
          runCreateSessionAudioClip(t.bridge, {
            slotId: t.emptyMidiSlot,
            filePath: 'C:\\Samples\\gone.wav',
          }),
        'BAD_INPUT',
      ],
    ];
    for (const [label, run, expected] of cases) {
      await expect(run(), label).rejects.toSatisfy((e) => code(e, expected));
    }
    expect(t.spy).not.toHaveBeenCalled();
    expect(t.bridge.transactionCount).toBe(steps);
  });

  it('still imports and creates for a good slot', async () => {
    const t = setup();
    const result = await runCreateSessionAudioClip(t.bridge, {
      slotId: t.emptyAudioSlot,
      filePath: WAV,
    });
    expect(result.imported).toBeDefined();
    expect(t.spy).toHaveBeenCalledTimes(1);
  });
});

describe('Arrangement audio clip refuses before the copy', () => {
  it('a MIDI, return, main or stale track', async () => {
    const t = setup();
    const stale = await staleTrack(t.bridge);
    const steps = t.bridge.transactionCount;
    const cases: [string, TrackId, string][] = [
      ['midi', t.midi, 'WRONG_TYPE'],
      ['return', t.returnId, 'WRONG_TYPE'],
      ['main', t.mainId, 'WRONG_TYPE'],
      ['stale', stale.id, 'STALE_REFERENCE'],
    ];
    for (const [label, trackId, expected] of cases) {
      await expect(
        runCreateArrangementAudioClip(t.bridge, { trackId, startBeat: 0, filePath: WAV }),
        label,
      ).rejects.toSatisfy((e) => code(e, expected));
    }
    expect(t.spy).not.toHaveBeenCalled();
    expect(t.bridge.transactionCount).toBe(steps);
  });
});

describe('live_load_sample refuses before the copy', () => {
  it('an audio, return, main or stale track, and an index past the end', async () => {
    const t = setup();
    const stale = await staleTrack(t.bridge);
    const steps = t.bridge.transactionCount;
    const cases: [string, Parameters<typeof runLoadSample>[1], string][] = [
      ['audio', { filePath: WAV, trackId: t.audio }, 'WRONG_TYPE'],
      ['return', { filePath: WAV, trackId: t.returnId }, 'WRONG_TYPE'],
      ['main', { filePath: WAV, trackId: t.mainId }, 'WRONG_TYPE'],
      ['stale', { filePath: WAV, trackId: stale.id }, 'STALE_REFERENCE'],
      ['index', { filePath: WAV, trackId: t.midi, index: 99 }, 'BAD_INPUT'],
    ];
    for (const [label, args, expected] of cases) {
      await expect(runLoadSample(t.bridge, args), label).rejects.toSatisfy((e) =>
        code(e, expected),
      );
    }
    expect(t.spy).not.toHaveBeenCalled();
    expect(t.bridge.transactionCount).toBe(steps);
  });

  it('a chain of a rack on an audio track, a stale chain and an index past the end', async () => {
    const t = setup();
    const rack = await t.bridge.insertDevice(t.audio, 'Audio Effect Rack', 0);
    const audioChain = await t.bridge.insertChain(rack.id, 0);
    const midiRack = await t.bridge.insertDevice(t.midi, 'Instrument Rack', 0);
    const midiChain = await t.bridge.insertChain(midiRack.id, 0);
    const goneRack = await t.bridge.insertDevice(t.midi, 'Audio Effect Rack', 0);
    const goneChain = await t.bridge.insertChain(goneRack.id, 0);
    await t.bridge.deleteDevice(goneRack.id);
    const steps = t.bridge.transactionCount;
    const cases: [string, Parameters<typeof runLoadSample>[1], string][] = [
      ['audio chain', { filePath: WAV, chainId: audioChain.id }, 'WRONG_TYPE'],
      ['stale chain', { filePath: WAV, chainId: goneChain.id }, 'STALE_REFERENCE'],
      ['index', { filePath: WAV, chainId: midiChain.id, index: 5 }, 'BAD_INPUT'],
    ];
    for (const [label, args, expected] of cases) {
      await expect(runLoadSample(t.bridge, args), label).rejects.toSatisfy((e) =>
        code(e, expected),
      );
    }
    expect(t.spy).not.toHaveBeenCalled();
    expect(t.bridge.transactionCount).toBe(steps);
    // The same call on a MIDI-track chain works.
    await expect(
      runLoadSample(t.bridge, { filePath: WAV, chainId: midiChain.id }),
    ).resolves.toMatchObject({ inserted: true });
  });
});

describe('the fake refuses an instrument where Live would', () => {
  it('Simpler, Instrument Rack and Drum Rack on an audio, return or main track', async () => {
    const t = setup();
    for (const trackId of [t.audio, t.returnId, t.mainId]) {
      for (const name of ['Simpler', 'Instrument Rack', 'Drum Rack']) {
        await expect(t.bridge.insertDevice(trackId, name, 0), name).rejects.toSatisfy((e) =>
          code(e, 'WRONG_TYPE'),
        );
      }
      await t.bridge.insertDevice(trackId, 'Reverb', 0);
    }
  });

  it('an instrument into a chain of a rack on an audio track, but an effect is fine', async () => {
    const t = setup();
    const rack = await t.bridge.insertDevice(t.audio, 'Audio Effect Rack', 0);
    const chain = await t.bridge.insertChain(rack.id, 0);
    await expect(t.bridge.insertChainDevice(chain.id, 'Simpler', 0)).rejects.toSatisfy((e) =>
      code(e, 'WRONG_TYPE'),
    );
    await expect(t.bridge.insertChainDevice(chain.id, 'Reverb', 0)).resolves.toBeDefined();
  });

  it('getSlotTarget and getChainTarget report the facts the handlers check', async () => {
    const t = setup();
    expect(t.bridge.getSlotTarget(t.emptyAudioSlot)).toMatchObject({
      trackId: t.audio,
      trackKind: 'audio',
      occupied: false,
    });
    expect(t.bridge.getSlotTarget(t.emptyMidiSlot).trackKind).toBe('midi');
    await t.bridge.createSessionAudioClip(t.emptyAudioSlot, { filePath: WAV });
    expect(t.bridge.getSlotTarget(t.emptyAudioSlot).occupied).toBe(true);
    const rack = await t.bridge.insertDevice(t.midi, 'Drum Rack', 0);
    const chain = await t.bridge.insertChain(rack.id, 0);
    expect(t.bridge.getChainTarget(chain.id)).toMatchObject({
      rackType: 'drum-rack',
      isDrumChain: true,
      trackKind: 'midi',
      trackRole: 'track',
      deviceCount: 0,
    });
  });
});
