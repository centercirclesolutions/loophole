/** Loading a sample into a Simpler: bridge methods and the live_load_sample handler. */

import { describe, expect, it, vi } from 'vitest';

import { isBridgeErrorOfCode, sdkRejected } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import type { ChainId, DeviceId, TrackId } from '../ids.js';
import { runLoadSample } from '../handlers/samples.js';

const WAV = 'C:\\Samples\\snare.wav';
const IMPORTED = '/fake-project/Samples/Imported/snare.wav';

function drums(bridge: FakeLiveBridge): TrackId {
  return bridge.listTracks().find((track) => track.name === 'Drums')!.id;
}

/** The first pad of the seeded Drum Rack, and its Simpler. */
function firstPad(bridge: FakeLiveBridge): { chainId: ChainId; simplerId: DeviceId } {
  const rack = bridge.listDevices(drums(bridge), { includeChains: true })[0]!;
  const chain = rack.chains![0]!;
  return { chainId: chain.id, simplerId: chain.devices[0]!.id };
}

/**
 * A new, empty pad on the seeded Drum Rack. A rack chain holds one instrument (proven in
 * Live 12.4.25b2), so a Simpler is inserted into an empty pad, not next to the kick's.
 */
async function emptyPad(bridge: FakeLiveBridge): Promise<{ chainId: ChainId; index: number }> {
  const rack = bridge.listDevices(drums(bridge), { includeChains: true })[0]!;
  const index = rack.chains!.length;
  const chain = await bridge.insertChain(rack.id, index);
  return { chainId: chain.id, index };
}

function padDevices(bridge: FakeLiveBridge, index: number) {
  return bridge.listDevices(drums(bridge), { includeChains: true })[0]!.chains![index]!.devices;
}

function code(error: unknown, expected: string): boolean {
  return isBridgeErrorOfCode(error, expected as never);
}

describe('loadSample and insertChainDevice on the fake', () => {
  it('replaces the sample of a Simpler in one undo step and reports it in the listing', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { simplerId } = firstPad(bridge);
    const summary = await bridge.loadSample(simplerId, WAV);
    expect(summary).toMatchObject({ id: simplerId, type: 'simpler', samplePath: WAV });
    expect(bridge.transactionCount).toBe(1);
    const listed = bridge.listDevices(drums(bridge), { includeChains: true })[0]!;
    expect(listed.chains![0]!.devices[0]!.samplePath).toBe(WAV);
    expect(listed.chains![1]!.devices[0]!.samplePath).toBe('/samples/snare.wav');
  });

  it('refuses a device that is not a Simpler, a bad path and a missing file without a step', async () => {
    const bridge = FakeLiveBridge.seeded();
    bridge.markFileMissing('C:\\Samples\\gone.wav');
    const { simplerId } = firstPad(bridge);
    const rack = bridge.listDevices(drums(bridge))[0]!;
    await expect(bridge.loadSample(rack.id, WAV)).rejects.toSatisfy((e) => code(e, 'WRONG_TYPE'));
    for (const path of ['snare.wav', 'C:\\Samples\\snare.mp4', 'C:\\Samples\\gone.wav']) {
      await expect(bridge.loadSample(simplerId, path)).rejects.toSatisfy((e) =>
        code(e, 'BAD_INPUT'),
      );
    }
    expect(bridge.transactionCount).toBe(0);
    expect(
      bridge.listDevices(drums(bridge), { includeChains: true })[0]!.chains![0]!.devices[0]!
        .samplePath,
    ).toBe('/samples/kick.wav');
  });

  it('inserts a built-in device in a chain at an index, one undo step, and refuses unknown names', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { chainId } = firstPad(bridge);
    const inserted = await bridge.insertChainDevice(chainId, 'Reverb', 0);
    expect(inserted.name).toBe('Reverb');
    expect(bridge.transactionCount).toBe(1);
    const chain = bridge.listDevices(drums(bridge), { includeChains: true })[0]!.chains![0]!;
    expect(chain.devices.map((d) => d.name)).toEqual(['Reverb', 'Simpler']);
    await expect(bridge.insertChainDevice(chainId, 'Not A Device', 0)).rejects.toSatisfy((e) =>
      code(e, 'SDK_REJECTED'),
    );
    await expect(bridge.insertChainDevice(chainId, 'Reverb', -1)).rejects.toSatisfy((e) =>
      code(e, 'BAD_INPUT'),
    );
    expect(bridge.transactionCount).toBe(1);
  });

  it('a track reference is WRONG_TYPE as a chain', async () => {
    const bridge = FakeLiveBridge.seeded();
    await expect(
      bridge.insertChainDevice(drums(bridge) as unknown as ChainId, 'Reverb', 0),
    ).rejects.toSatisfy((e) => code(e, 'WRONG_TYPE'));
  });
});

describe('runLoadSample', () => {
  it('replaces an existing Simpler sample with the imported copy', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { simplerId } = firstPad(bridge);
    const result = await runLoadSample(bridge, { filePath: WAV, deviceId: simplerId });
    expect(result).toMatchObject({
      inserted: false,
      device: { id: simplerId, samplePath: IMPORTED },
      imported: { sourcePath: WAV, importedPath: IMPORTED },
    });
    expect(bridge.transactionCount).toBe(1);
  });

  it('uses the original path when told not to import', async () => {
    const bridge = FakeLiveBridge.seeded();
    const spy = vi.spyOn(bridge, 'importIntoProject');
    const { simplerId } = firstPad(bridge);
    const result = await runLoadSample(bridge, {
      filePath: WAV,
      deviceId: simplerId,
      importIntoProject: false,
    });
    expect(result.device.samplePath).toBe(WAV);
    expect(result.imported).toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
  });

  it('inserts a Simpler on a track at the index and loads into it: two undo steps', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = bridge.listTracks().find((track) => track.name === 'Bass')!.id;
    const before = bridge.listDevices(bass).length;
    const result = await runLoadSample(bridge, { filePath: WAV, trackId: bass, index: 0 });
    expect(result.inserted).toBe(true);
    const devices = bridge.listDevices(bass);
    expect(devices).toHaveLength(before + 1);
    expect(devices[0]).toMatchObject({ type: 'simpler', samplePath: IMPORTED });
    expect(devices[0]!.id).toBe(result.device.id);
    expect(bridge.transactionCount).toBe(2);
  });

  it('inserts a Simpler in a chain and loads into it', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { chainId, index } = await emptyPad(bridge);
    const result = await runLoadSample(bridge, { filePath: WAV, chainId, index: 0 });
    const devices = padDevices(bridge, index);
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ id: result.device.id, samplePath: IMPORTED });
  });

  it('a second Simpler in a pad that has one is refused by Live, as proven', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { chainId } = firstPad(bridge);
    await expect(runLoadSample(bridge, { filePath: WAV, chainId, index: 1 })).rejects.toSatisfy(
      (e) => code(e, 'SDK_REJECTED'),
    );
    expect(padDevices(bridge, 0)).toHaveLength(1);
  });

  it('needs exactly one target and refuses index with deviceId', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { simplerId, chainId } = firstPad(bridge);
    await expect(runLoadSample(bridge, { filePath: WAV })).rejects.toSatisfy((e) =>
      code(e, 'BAD_INPUT'),
    );
    await expect(
      runLoadSample(bridge, { filePath: WAV, deviceId: simplerId, chainId }),
    ).rejects.toSatisfy((e) => code(e, 'BAD_INPUT'));
    await expect(
      runLoadSample(bridge, { filePath: WAV, deviceId: simplerId, index: 0 }),
    ).rejects.toSatisfy((e) => code(e, 'BAD_INPUT'));
  });

  it('changes and copies nothing when the path is bad, even for an insert', async () => {
    const bridge = FakeLiveBridge.seeded();
    bridge.markFileMissing('C:\\Samples\\gone.wav');
    const spy = vi.spyOn(bridge, 'importIntoProject');
    const { chainId } = firstPad(bridge);
    for (const filePath of ['snare.wav', 'C:\\Samples\\notes.txt', 'C:\\Samples\\gone.wav']) {
      await expect(runLoadSample(bridge, { filePath, chainId })).rejects.toSatisfy((e) =>
        code(e, 'BAD_INPUT'),
      );
    }
    expect(spy).not.toHaveBeenCalled();
    expect(bridge.transactionCount).toBe(0);
  });

  it('refuses a non-Simpler device before copying the file', async () => {
    const bridge = FakeLiveBridge.seeded();
    const spy = vi.spyOn(bridge, 'importIntoProject');
    const rack = bridge.listDevices(drums(bridge))[0]!;
    await expect(runLoadSample(bridge, { filePath: WAV, deviceId: rack.id })).rejects.toSatisfy(
      (e) => code(e, 'WRONG_TYPE'),
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('deletes the Simpler it inserted when the sample load fails, and says so', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { chainId, index } = await emptyPad(bridge);
    bridge.markFileUnloadable(IMPORTED);
    const before = padDevices(bridge, index);
    const error = await runLoadSample(bridge, { filePath: WAV, chainId }).catch((e: unknown) => e);
    expect(isBridgeErrorOfCode(error, 'SDK_REJECTED')).toBe(true);
    expect((error as { message: string }).message).toBe('Failed to insert device');
    const after = padDevices(bridge, index);
    expect(after.map((d) => d.id)).toEqual(before.map((d) => d.id));
    const hint = (error as { hint: string }).hint;
    expect(hint).toContain('was deleted again');
    expect(hint).not.toContain('live_delete_device');
    expect(hint).toContain('already copied to');
  });

  it('on a MIDI track the failed insert leaves the track as it was', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = bridge.listTracks().find((t) => t.name === 'Bass')!.id;
    const before = bridge.listDevices(track);
    bridge.markFileUnloadable('C:\\Samples\\bad.wav');
    await expect(
      runLoadSample(bridge, {
        filePath: 'C:\\Samples\\bad.wav',
        trackId: track,
        importIntoProject: false,
      }),
    ).rejects.toSatisfy((e) => code(e, 'SDK_REJECTED'));
    expect(bridge.listDevices(track)).toEqual(before);
  });

  it('names the empty Simpler when the cleanup delete fails too', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { chainId, index } = await emptyPad(bridge);
    vi.spyOn(bridge, 'loadSample').mockRejectedValueOnce(new Error('Live refused the sample.'));
    vi.spyOn(bridge, 'deleteDevice').mockRejectedValueOnce(new Error('Live refused the delete.'));
    const error = await runLoadSample(bridge, { filePath: WAV, chainId }).catch((e: unknown) => e);
    expect(isBridgeErrorOfCode(error, 'SDK_REJECTED')).toBe(true);
    expect((error as { message: string }).message).toBe('Live refused the sample.');
    const left = padDevices(bridge, index)[0]!;
    expect(left).toMatchObject({ type: 'simpler', samplePath: null });
    const hint = (error as { hint: string }).hint;
    expect(hint).toContain('failed (Live refused the delete.)');
    expect(hint).toContain(left.id);
    expect(hint).toContain('live_delete_device');
    expect(hint).not.toContain('was deleted again');
    expect((error as { subjectId?: string }).subjectId).toBe(left.id);
  });

  it('does not rewrite the error when nothing was inserted', async () => {
    const bridge = FakeLiveBridge.seeded();
    const { simplerId } = firstPad(bridge);
    vi.spyOn(bridge, 'loadSample').mockRejectedValueOnce(sdkRejected('Live refused the sample.'));
    const error = await runLoadSample(bridge, { filePath: WAV, deviceId: simplerId }).catch(
      (e: unknown) => e,
    );
    expect((error as { hint: string }).hint).not.toContain('live_delete_device');
  });
});
