/** The fake is no friendlier than the SDK typings and the adapter where those are known. */

import { describe, expect, it } from 'vitest';

import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';

const WAV = 'C:\\Samples\\kick.wav';

function audioTrack(bridge: FakeLiveBridge) {
  return bridge.listTracks().find((track) => track.kind === 'audio')!.id;
}

describe('audio clip length', () => {
  it('caps a non-looping Arrangement clip at the natural length of the sample', async () => {
    const bridge = FakeLiveBridge.seeded();
    bridge.setAudioFileLength(WAV, 4);
    const clip = await bridge.createArrangementAudioClip(audioTrack(bridge), {
      filePath: WAV,
      startTime: 8,
      duration: 16,
    });
    expect(clip).toMatchObject({ startTime: 8, endTime: 12, duration: 4 });
  });

  it('keeps a duration shorter than the sample, and a looping clip may be longer', async () => {
    const bridge = FakeLiveBridge.seeded();
    bridge.setAudioFileLength(WAV, 4);
    const short = await bridge.createArrangementAudioClip(audioTrack(bridge), {
      filePath: WAV,
      startTime: 0,
      duration: 2,
    });
    expect(short.duration).toBe(2);
    const looped = await bridge.createArrangementAudioClip(audioTrack(bridge), {
      filePath: WAV,
      startTime: 16,
      duration: 16,
      isWarped: true,
      loopSettings: { looping: true, startMarker: 0, endMarker: 4, loopStart: 0, loopEnd: 4 },
    });
    expect(looped.duration).toBe(16);
  });
});

describe('importIntoProject inside a transaction', () => {
  it('is refused as the adapter refuses it', async () => {
    const bridge = FakeLiveBridge.seeded();
    await expect(bridge.transaction(() => bridge.importIntoProject(WAV))).rejects.toSatisfy((e) =>
      isBridgeErrorOfCode(e, 'BAD_INPUT'),
    );
    await expect(bridge.importIntoProject(WAV)).resolves.toMatchObject({ sourcePath: WAV });
  });
});

describe('device insert index', () => {
  it('past the end of a track or a chain is BAD_INPUT, not clamped', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bridge.listTracks().find((t) => t.name === 'Bass')!.id;
    const count = bridge.listDevices(track).length;
    await expect(bridge.insertDevice(track, 'Reverb', count + 1)).rejects.toSatisfy((e) =>
      isBridgeErrorOfCode(e, 'BAD_INPUT'),
    );
    expect(bridge.listDevices(track)).toHaveLength(count);
    await bridge.insertDevice(track, 'Reverb', count);
    expect(bridge.listDevices(track)).toHaveLength(count + 1);

    const drums = bridge.listTracks().find((t) => t.name === 'Drums')!.id;
    const chain = bridge.listDevices(drums, { includeChains: true })[0]!.chains![0]!;
    const inChain = chain.devices.length;
    await expect(bridge.insertChainDevice(chain.id, 'Reverb', inChain + 1)).rejects.toSatisfy((e) =>
      isBridgeErrorOfCode(e, 'BAD_INPUT'),
    );
    await bridge.insertChainDevice(chain.id, 'Reverb', inChain);
  });
});
