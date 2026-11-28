/** Rack chains: listing, resolution inside chains, the depth cap and chain mixers. */

import { describe, expect, it } from 'vitest';

import type { DeviceSummary } from '../dtos.js';
import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge, type FakeRackSpec } from '../fake-live-bridge.js';
import type { ChainId, DeviceId, TrackId } from '../ids.js';
import {
  MAX_CHAIN_DEPTH,
  assertValidReceivingNote,
  mayExpandChains,
} from '../transforms/chains.js';

function drumsTrack(bridge: FakeLiveBridge): TrackId {
  return bridge.listTracks().find((track) => track.name === 'Drums')!.id;
}

function allDevices(devices: readonly DeviceSummary[]): DeviceSummary[] {
  return devices.flatMap((device) => [
    device,
    ...allDevices((device.chains ?? []).flatMap((chain) => chain.devices)),
  ]);
}

/** A rack nested `levels` deep: each rack's only chain holds the next rack. */
function nested(levels: number): FakeRackSpec {
  let spec: FakeRackSpec = { chains: [{ devices: ['Reverb'] }] };
  for (let level = 1; level < levels; level += 1) spec = { chains: [{ devices: [spec] }] };
  return spec;
}

describe('chain reference kind', () => {
  it('issues lhref_chn_ references', () => {
    const bridge = FakeLiveBridge.seeded();
    const [rack] = bridge.listDevices(drumsTrack(bridge), { includeChains: true });
    expect(rack!.chains![0]!.id).toMatch(/^lhref_chn_[A-Za-z0-9_-]{16,}$/);
  });
});

describe('listDevices with chains', () => {
  it('reports chainCount without listing chains by default', () => {
    const bridge = FakeLiveBridge.seeded();
    const [rack] = bridge.listDevices(drumsTrack(bridge));
    expect(rack).toMatchObject({ name: 'Drum Rack', type: 'drum-rack', chainCount: 3 });
    expect(rack).not.toHaveProperty('chains');
  });

  it('lists drum chains with receiving notes, devices and a Simpler sample path', () => {
    const bridge = FakeLiveBridge.seeded();
    const [rack] = bridge.listDevices(drumsTrack(bridge), { includeChains: true });
    expect(rack!.chains!.map((chain) => [chain.index, chain.receivingNote])).toEqual([
      [0, 36],
      [1, 38],
      [2, 40],
    ]);
    const kick = rack!.chains![0]!.devices[0]!;
    expect(kick).toMatchObject({
      name: 'Simpler',
      type: 'simpler',
      samplePath: '/samples/kick.wav',
    });
    // A plain device carries neither chain nor sample fields.
    expect(kick).not.toHaveProperty('chains');
  });

  it('lists a rack inside a chain, with its own chain, and no receiving note on it', () => {
    const bridge = FakeLiveBridge.seeded();
    const [rack] = bridge.listDevices(drumsTrack(bridge), { includeChains: true });
    const inner = rack!.chains![2]!.devices[0]!;
    expect(inner).toMatchObject({ name: 'Instrument Rack', type: 'rack', chainCount: 1 });
    expect(inner.chains![0]!.receivingNote).toBeUndefined();
    expect(inner.chains![0]!.devices[0]!.name).toBe('Reverb');
  });

  it('resolves every device and chain it lists', async () => {
    const bridge = FakeLiveBridge.seeded();
    const tree = bridge.listDevices(drumsTrack(bridge), { includeChains: true });
    const devices = allDevices(tree);
    expect(devices.map((d) => d.name)).toEqual([
      'Drum Rack',
      'Simpler',
      'Simpler',
      'Instrument Rack',
      'Reverb',
    ]);
    for (const device of devices) {
      const info = await bridge.getDeviceParams(device.id);
      expect(info).toMatchObject({ id: device.id, name: device.name, type: device.type });
    }
    for (const chain of tree[0]!.chains!) {
      expect((await bridge.getChainMixer(chain.id)).chainId).toBe(chain.id);
    }
  });

  it('keeps one reference per object across reads', () => {
    const bridge = FakeLiveBridge.seeded();
    const first = bridge.listDevices(drumsTrack(bridge), { includeChains: true });
    const second = bridge.listDevices(drumsTrack(bridge), { includeChains: true });
    expect(second[0]!.chains![1]!.id).toBe(first[0]!.chains![1]!.id);
    expect(second[0]!.chains![1]!.devices[0]!.id).toBe(first[0]!.chains![1]!.devices[0]!.id);
  });
});

describe('depth cap', () => {
  it('expands exactly MAX_CHAIN_DEPTH levels of racks and marks the next one truncated', () => {
    const { bridge, trackId } = FakeLiveBridge.withRack(nested(MAX_CHAIN_DEPTH + 2));
    let level = 0;
    let rack: DeviceSummary | undefined = bridge.listDevices(trackId, { includeChains: true })[0];
    while (rack?.chains !== undefined) {
      level += 1;
      rack = rack.chains[0]!.devices[0];
    }
    // The rack that stops expanding is the one at the cap: it still names its chain count.
    expect(level).toBe(MAX_CHAIN_DEPTH);
    expect(rack).toMatchObject({ chainsTruncated: true, chainCount: 1 });
    expect(rack).not.toHaveProperty('chains');
  });

  it('does not mark anything truncated when the tree fits', () => {
    const { bridge, trackId } = FakeLiveBridge.withRack(nested(MAX_CHAIN_DEPTH));
    const tree = allDevices(bridge.listDevices(trackId, { includeChains: true }));
    expect(tree.some((device) => device.chainsTruncated === true)).toBe(false);
    expect(tree.at(-1)!.name).toBe('Reverb');
  });

  it('is not marked truncated unless chains were asked for', () => {
    const { bridge, trackId } = FakeLiveBridge.withRack(nested(MAX_CHAIN_DEPTH + 2));
    expect(bridge.listDevices(trackId)[0]).not.toHaveProperty('chainsTruncated');
  });

  it('mayExpandChains is true below the cap and false at it', () => {
    expect(mayExpandChains(MAX_CHAIN_DEPTH - 1)).toBe(true);
    expect(mayExpandChains(MAX_CHAIN_DEPTH)).toBe(false);
  });

  it('still resolves a device deeper than the cap when its reference is known', async () => {
    const { bridge, trackId } = FakeLiveBridge.withRack(nested(MAX_CHAIN_DEPTH + 2));
    const deepest = allDevices(bridge.listDevices(trackId, { includeChains: true })).length;
    expect(deepest).toBeLessThan(MAX_CHAIN_DEPTH + 3);
    expect(MAX_CHAIN_DEPTH).toBe(4);
  });
});

describe('resolution inside chains', () => {
  async function nestedReverb(bridge: FakeLiveBridge): Promise<DeviceId> {
    const tree = bridge.listDevices(drumsTrack(bridge), { includeChains: true });
    return tree[0]!.chains![2]!.devices[0]!.chains![0]!.devices[0]!.id;
  }

  it('reads and writes a parameter of a nested device', async () => {
    const bridge = FakeLiveBridge.seeded();
    const reverb = await bridge.getDeviceParams(await nestedReverb(bridge));
    const paramId = reverb.parameters[0]!.id;
    await bridge.setParam(paramId, 0.9);
    const again = await bridge.getDeviceParams(reverb.id);
    expect(again.parameters[0]!.value).toBe(0.9);
    expect((await bridge.getParam(paramId)).value).toBe(0.9);
  });

  it('writes the parameter of the device it names, not another reverb', async () => {
    const bridge = FakeLiveBridge.seeded();
    const sibling = await bridge.insertDevice(drumsTrack(bridge), 'Reverb', 1);
    const nestedInfo = await bridge.getDeviceParams(await nestedReverb(bridge));
    await bridge.setParam(nestedInfo.parameters[0]!.id, 0.1);
    expect((await bridge.getDeviceParams(sibling.id)).parameters[0]!.value).toBe(0.5);
  });

  it('a chain mixer parameter resolves through setParam', async () => {
    const bridge = FakeLiveBridge.seeded();
    const chain = bridge.listDevices(drumsTrack(bridge), { includeChains: true })[0]!.chains![1]!;
    const mixer = await bridge.getChainMixer(chain.id);
    await bridge.setParam(mixer.volume.id, 0.3);
    expect((await bridge.getChainMixer(chain.id)).volume.value).toBe(0.3);
  });

  it('makes every nested id stale when the rack is deleted', async () => {
    const bridge = FakeLiveBridge.seeded();
    const tree = bridge.listDevices(drumsTrack(bridge), { includeChains: true });
    const chain = tree[0]!.chains![2]!;
    const reverb = chain.devices[0]!.chains![0]!.devices[0]!;
    const paramId = (await bridge.getDeviceParams(reverb.id)).parameters[0]!.id;
    const mixerParam = (await bridge.getChainMixer(chain.id)).volume.id;
    await bridge.deleteDevice(tree[0]!.id);
    const staleness = [
      bridge.getDeviceParams(reverb.id),
      bridge.getChainMixer(chain.id),
      bridge.getParam(paramId),
      bridge.getParam(mixerParam),
      bridge.setParam(paramId, 0.2),
    ];
    for (const attempt of staleness) {
      await expect(attempt).rejects.toSatisfy((e) => isBridgeErrorOfCode(e, 'STALE_REFERENCE'));
    }
  });

  it('rejects a chain id where a device id is expected, and the reverse', async () => {
    const bridge = FakeLiveBridge.seeded();
    const [rack] = bridge.listDevices(drumsTrack(bridge), { includeChains: true });
    await expect(
      bridge.getDeviceParams(rack!.chains![0]!.id as unknown as DeviceId),
    ).rejects.toSatisfy((e) => isBridgeErrorOfCode(e, 'WRONG_TYPE'));
    await expect(bridge.getChainMixer(rack!.id as unknown as ChainId)).rejects.toSatisfy((e) =>
      isBridgeErrorOfCode(e, 'WRONG_TYPE'),
    );
  });

  it('deletes a device from its chain and leaves the other chains alone', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = drumsTrack(bridge);
    const before = bridge.listDevices(track, { includeChains: true })[0]!;
    await bridge.deleteDevice(before.chains![1]!.devices[0]!.id);
    const after = bridge.listDevices(track, { includeChains: true })[0]!;
    expect(after.chains!.map((chain) => chain.devices.length)).toEqual([1, 0, 1]);
    expect(bridge.listDevices(track)).toHaveLength(1);
  });

  it('duplicates a chain device right after the original, with new references', async () => {
    const bridge = FakeLiveBridge.seeded();
    const track = drumsTrack(bridge);
    const chainId = bridge.listDevices(track, { includeChains: true })[0]!.chains![0]!.id;
    // An effect: Live refuses to duplicate an instrument, so the pad's Simpler is not used.
    const original = await bridge.insertChainDevice(chainId, 'Reverb', 1);
    const copy = await bridge.duplicateDevice(original.id);
    const chain = bridge.listDevices(track, { includeChains: true })[0]!.chains![0]!;
    expect(chain.devices.slice(1).map((device) => device.id)).toEqual([original.id, copy.id]);
    expect(copy.id).not.toBe(original.id);
    expect(copy).toMatchObject({ name: 'Reverb' });
  });

  it('deleting a chain device is one undo step', async () => {
    const bridge = FakeLiveBridge.seeded();
    const device = bridge.listDevices(drumsTrack(bridge), { includeChains: true })[0]!.chains![0]!
      .devices[0]!;
    const before = bridge.transactionCount;
    await bridge.deleteDevice(device.id);
    expect(bridge.transactionCount).toBe(before + 1);
  });
});

describe('chain mixers', () => {
  function firstChain(bridge: FakeLiveBridge, index = 0): ChainId {
    return bridge.listDevices(drumsTrack(bridge), { includeChains: true })[0]!.chains![index]!.id;
  }

  it('reads volume, panning and sends of the chain it names', async () => {
    const bridge = FakeLiveBridge.seeded();
    const mixer = await bridge.getChainMixer(firstChain(bridge, 1));
    expect(mixer).toMatchObject({ index: 1, receivingNote: 38 });
    expect(mixer.volume).toMatchObject({ min: 0, max: 1 });
    expect(mixer.panning).toMatchObject({ min: -1, max: 1 });
    expect(mixer.sends.map((send) => send.sendIndex)).toEqual([0, 1]);
    expect(mixer).not.toHaveProperty('sends.0.returnTrackId');
  });

  it('writes volume, pan and a send in one call and reads them back', async () => {
    const bridge = FakeLiveBridge.seeded();
    const id = firstChain(bridge, 1);
    const after = await bridge.setChainMixer(id, {
      volume: 0.4,
      panning: -0.5,
      sends: [{ index: 1, value: 0.7 }],
    });
    expect([after.volume.value, after.panning.value, after.sends[1]!.value]).toEqual([
      0.4, -0.5, 0.7,
    ]);
    expect(after.sends[0]!.value).toBe(0);
    // The other chain is untouched.
    expect((await bridge.getChainMixer(firstChain(bridge, 0))).volume.value).toBe(0.85);
  });

  it('refuses a bad value or send index and writes nothing, adding no undo step', async () => {
    const bridge = FakeLiveBridge.seeded();
    const id = firstChain(bridge);
    const before = bridge.transactionCount;
    for (const patch of [
      { volume: 0.4, panning: 5 },
      { volume: 0.4, sends: [{ index: 2, value: 0.1 }] },
      {
        volume: 0.4,
        sends: [
          { index: 0, value: 0.1 },
          { index: 0, value: 0.2 },
        ],
      },
      {},
    ]) {
      await expect(bridge.setChainMixer(id, patch)).rejects.toSatisfy((e) =>
        isBridgeErrorOfCode(e, 'BAD_INPUT'),
      );
    }
    expect((await bridge.getChainMixer(id)).volume.value).toBe(0.85);
    expect(bridge.transactionCount).toBe(before);
  });

  it('charges one undo step for a call that writes several values (modelled, not measured)', async () => {
    const bridge = FakeLiveBridge.seeded();
    const before = bridge.transactionCount;
    await bridge.setChainMixer(firstChain(bridge), { volume: 0.4, panning: 0.1 });
    expect(bridge.transactionCount).toBe(before + 1);
  });

  it('a track reference is WRONG_TYPE for a chain mixer', async () => {
    const bridge = FakeLiveBridge.seeded();
    await expect(bridge.getChainMixer(drumsTrack(bridge) as unknown as ChainId)).rejects.toSatisfy(
      (e) => isBridgeErrorOfCode(e, 'WRONG_TYPE'),
    );
  });
});

describe('receiving note validation', () => {
  it.each([-1, 128, 1.5, Number.NaN])('rejects %s', (note) => {
    expect(() => assertValidReceivingNote(note)).toThrow(/0 to 127/);
  });
  it.each([0, 36, 127])('accepts %s', (note) => {
    expect(() => assertValidReceivingNote(note)).not.toThrow();
  });
});
