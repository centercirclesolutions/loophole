import { describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => {
  class DataModelObject {
    constructor(id) {
      this.handle = { id };
    }
  }
  class Device extends DataModelObject {
    parameters = [];
    name = 'Device';
  }
  class RackDevice extends Device {
    chains = [];
  }
  class DrumRack extends RackDevice {}
  class Simpler extends Device {
    sample = null;
  }
  class Chain extends DataModelObject {
    devices = [];
    deleted = [];
    async deleteDevice(device) {
      this.deleted.push(device);
      this.devices.splice(this.devices.indexOf(device), 1);
    }
  }
  class DrumChain extends Chain {
    receivingNote = 36;
  }
  class MidiTrack extends DataModelObject {}
  class AudioTrack extends DataModelObject {}
  return {
    DataModelObject,
    Device,
    RackDevice,
    DrumRack,
    Simpler,
    Chain,
    DrumChain,
    MidiTrack,
    AudioTrack,
    GridQuantization: {},
  };
});

vi.mock('@ableton-extensions/sdk', () => sdk);

import { MAX_CHAIN_DEPTH } from '@othmanadi/loophole-core';
import { AbletonLiveBridge } from './live-bridge.ableton.js';
import { ReferenceService } from './reference-service.js';

let nextId = 1n;
function param(name, value = 0.5) {
  const p = new sdk.DataModelObject(nextId++);
  Object.assign(p, {
    name,
    min: 0,
    max: 1,
    isQuantized: false,
    defaultValue: 0.5,
    valueItems: [],
    value,
    getValue: async () => p.value,
    setValue: vi.fn(async (v) => {
      p.value = v;
    }),
  });
  return p;
}
function mixer(sendCount = 2) {
  return {
    volume: param('Volume', 0.85),
    panning: param('Pan', 0),
    sends: Array.from({ length: sendCount }, (_, i) => param(`Send ${i}`, 0)),
  };
}
function device(Class, name, chains) {
  const d = new Class(nextId++);
  d.name = name;
  d.parameters = [param('P1'), param('P2')];
  if (chains !== undefined) d.chains = chains;
  return d;
}
function chain(Class, devices, receivingNote) {
  const c = new Class(nextId++);
  c.devices = devices;
  c.mixer = mixer();
  if (receivingNote !== undefined) c.receivingNote = receivingNote;
  return c;
}
function track(devices) {
  return {
    ...new sdk.MidiTrack(nextId++),
    handle: { id: nextId++ },
    name: 'Track',
    clipSlots: [],
    arrangementClips: [],
    devices,
    mixer: mixer(),
    deleteDevice: vi.fn(async (d) => {
      devices.splice(devices.indexOf(d), 1);
    }),
  };
}

function build(devices, mainDevices = [], referenceOptions = {}) {
  const t = track(devices);
  const song = {
    tracks: [t],
    returnTracks: [],
    mainTrack: { ...track(mainDevices), name: 'Main' },
    scenes: [],
    cuePoints: [],
  };
  const ctx = {
    application: { song },
    withinTransaction: (operation) => {
      try {
        return operation();
      } catch (error) {
        throw new Error('transaction callback failed', { cause: error });
      }
    },
    resources: { renderPreFxAudio: async () => '' },
  };
  const bridge = new AbletonLiveBridge(ctx, new ReferenceService(ctx, referenceOptions));
  return { bridge, track: t, trackId: bridge.listTracks()[0].id };
}

function drumRackWithPads() {
  const simpler = device(sdk.Simpler, 'Simpler');
  simpler.sample = { filePath: 'C:\\kits\\kick.wav' };
  const empty = device(sdk.Simpler, 'Simpler');
  const reverb = device(sdk.Device, 'Reverb');
  const inner = device(sdk.RackDevice, 'Instrument Rack', [chain(sdk.Chain, [reverb])]);
  const pads = [
    chain(sdk.DrumChain, [simpler], 36n),
    chain(sdk.DrumChain, [empty], 38n),
    chain(sdk.DrumChain, [inner], 40n),
  ];
  return { rack: device(sdk.DrumRack, 'Drum Rack', pads), pads, simpler, empty, reverb, inner };
}

describe('chain window and references', () => {
  function bigDrumRack(pads) {
    return device(
      sdk.DrumRack,
      'Drum Rack',
      Array.from({ length: pads }, (_, i) =>
        chain(sdk.DrumChain, [device(sdk.Simpler, 'Simpler')], BigInt(i)),
      ),
    );
  }

  it('issues references only for the chains it returns, so none of them is evicted', async () => {
    // 60 pads would need 121 references; the store holds 60. The mixer reads below add more.
    const { bridge, trackId } = build([bigDrumRack(60)], [], { maxEntries: 60 });
    const [windowed] = bridge.listDevices(trackId, {
      includeChains: true,
      chainOffset: 10,
      chainLimit: 4,
    });
    expect(windowed.chainCount).toBe(60);
    expect(windowed.chains.map((c) => c.index)).toEqual([10, 11, 12, 13]);
    expect(windowed.chains.map((c) => c.receivingNote)).toEqual([10, 11, 12, 13]);
    await bridge.getDeviceParams(windowed.id);
    for (const pad of windowed.chains) {
      await expect(bridge.getChainMixer(pad.id)).resolves.toMatchObject({ index: pad.index });
      await expect(bridge.getDeviceParams(pad.devices[0].id)).resolves.toBeDefined();
    }
  });

  it('without a window the same listing overflows the store and the first references are stale', async () => {
    const { bridge, trackId } = build([bigDrumRack(60)], [], { maxEntries: 60 });
    const [all] = bridge.listDevices(trackId, { includeChains: true });
    expect(all.chains).toHaveLength(60);
    await expect(bridge.getChainMixer(all.chains[0].id)).rejects.toMatchObject({
      code: 'STALE_REFERENCE',
    });
  });

  it('lists a nested rack from its first chain whatever the top-level offset', () => {
    const { rack } = drumRackWithPads();
    const { bridge, trackId } = build([rack]);
    const [listed] = bridge.listDevices(trackId, { includeChains: true, chainOffset: 2 });
    expect(listed.chains.map((c) => c.index)).toEqual([2]);
    expect(listed.chains[0].devices[0].chains).toHaveLength(1);
  });
});

describe('resolving a device or chain does not walk the whole Set', () => {
  function watchedRack() {
    let reads = 0;
    const other = device(sdk.RackDevice, 'Other Rack', [
      chain(sdk.Chain, [device(sdk.Device, 'EQ')]),
    ]);
    const chains = other.chains;
    Object.defineProperty(other, 'chains', {
      get() {
        reads += 1;
        return chains;
      },
    });
    return { other, reads: () => reads, reset: () => (reads = 0) };
  }

  it('a device and a chain resolve from their own locator, touching no other rack', async () => {
    const { rack } = drumRackWithPads();
    const watched = watchedRack();
    const { bridge, trackId } = build([watched.other, rack]);
    const [, listed] = bridge.listDevices(trackId, { includeChains: true });
    const simplerId = listed.chains[0].devices[0].id;
    watched.reset();
    await bridge.getDeviceParams(simplerId);
    await bridge.getChainMixer(listed.chains[1].id);
    expect(watched.reads()).toBe(0);
  });

  it('the same object under a different handle id is stale, not resolved from its locator', async () => {
    const { rack, simpler, pads } = drumRackWithPads();
    const { bridge, trackId } = build([rack]);
    const [listed] = bridge.listDevices(trackId, { includeChains: true });
    const simplerId = listed.chains[0].devices[0].id;
    const chainId = listed.chains[0].id;
    simpler.handle = { id: 999_999n };
    pads[0].handle = { id: 999_998n };
    await expect(bridge.getDeviceParams(simplerId)).rejects.toMatchObject({
      code: 'STALE_REFERENCE',
    });
    await expect(bridge.getChainMixer(chainId)).rejects.toMatchObject({
      code: 'STALE_REFERENCE',
    });
  });

  it('a device that moved is still found, by the full walk, and a deleted one is stale', async () => {
    const { rack, reverb, inner } = drumRackWithPads();
    const first = device(sdk.Device, 'First');
    const { bridge, trackId, track: t } = build([first, rack]);
    const [, listed] = bridge.listDevices(trackId, { includeChains: true });
    const reverbId = listed.chains[2].devices[0].chains[0].devices[0].id;
    t.devices.reverse();
    await expect(bridge.getDeviceParams(reverbId)).resolves.toMatchObject({ name: 'Reverb' });
    inner.chains[0].devices.length = 0;
    await expect(bridge.getDeviceParams(reverbId)).rejects.toMatchObject({
      code: 'STALE_REFERENCE',
    });
    expect(reverb).toBeDefined();
  });
});

describe('listDevices with chains through the adapter', () => {
  it('types a Drum Rack before a rack, reads receiving notes from BigInt, and reports samples', () => {
    const { rack } = drumRackWithPads();
    const { bridge, trackId } = build([rack]);
    const [listed] = bridge.listDevices(trackId, { includeChains: true });
    expect(listed).toMatchObject({ type: 'drum-rack', chainCount: 3 });
    expect(listed.chains.map((c) => c.receivingNote)).toEqual([36, 38, 40]);
    expect(listed.chains[0].devices[0]).toMatchObject({
      type: 'simpler',
      samplePath: 'C:\\kits\\kick.wav',
    });
    expect(listed.chains[1].devices[0]).toMatchObject({ type: 'simpler', samplePath: null });
    expect(listed.chains[2].devices[0]).toMatchObject({ type: 'rack', chainCount: 1 });
    expect(listed.chains[2].devices[0].chains[0]).not.toHaveProperty('receivingNote');
    expect(() => JSON.stringify(listed)).not.toThrow();
  });

  it('does not list chains unless asked, but still reports chainCount', () => {
    const { bridge, trackId } = build([drumRackWithPads().rack]);
    const [listed] = bridge.listDevices(trackId);
    expect(listed.chainCount).toBe(3);
    expect(listed).not.toHaveProperty('chains');
  });

  it('stops expanding at the core depth cap', () => {
    let rack = device(sdk.RackDevice, 'Rack', [chain(sdk.Chain, [device(sdk.Device, 'Reverb')])]);
    for (let level = 1; level < MAX_CHAIN_DEPTH + 2; level += 1) {
      rack = device(sdk.RackDevice, 'Rack', [chain(sdk.Chain, [rack])]);
    }
    const { bridge, trackId } = build([rack]);
    let level = 0;
    let current = bridge.listDevices(trackId, { includeChains: true })[0];
    while (current.chains !== undefined) {
      level += 1;
      current = current.chains[0].devices[0];
    }
    expect(level).toBe(MAX_CHAIN_DEPTH);
    expect(current).toMatchObject({ chainsTruncated: true, chainCount: 1 });
  });
});

describe('resolution inside chains through the adapter', () => {
  it('reads and writes a parameter of a device two racks deep', async () => {
    const { rack, reverb } = drumRackWithPads();
    const { bridge, trackId } = build([rack]);
    const listed = bridge.listDevices(trackId, { includeChains: true })[0];
    const id = listed.chains[2].devices[0].chains[0].devices[0].id;
    const info = await bridge.getDeviceParams(id);
    expect(info.name).toBe('Reverb');
    await bridge.setParam(info.parameters[1].id, 0.9);
    expect(reverb.parameters[1].setValue).toHaveBeenCalledWith(0.9);
    expect((await bridge.getDeviceParams(id)).parameters[1].value).toBe(0.9);
  });

  it('getChainTarget reports the rack type, the drum chain flag, the role and the device count', () => {
    const { rack } = drumRackWithPads();
    const { bridge, trackId } = build([rack]);
    const listed = bridge.listDevices(trackId, { includeChains: true })[0];
    expect(bridge.getChainTarget(listed.chains[0].id)).toMatchObject({
      rackType: 'drum-rack',
      isDrumChain: true,
      trackRole: 'track',
      deviceCount: 1,
    });
    const nested = listed.chains.flatMap((c) => c.devices).find((d) => d.chains !== undefined);
    expect(bridge.getChainTarget(nested.chains[0].id)).toMatchObject({
      rackType: 'rack',
      isDrumChain: false,
      trackRole: 'track',
      deviceCount: 1,
    });
  });

  it('getChainTarget says role main for a chain on the main track', () => {
    const { rack } = drumRackWithPads();
    const { bridge } = build([], [rack]);
    const [main] = bridge.findTrack('main');
    const listed = bridge.listDevices(main.id, { includeChains: true })[0];
    expect(bridge.getChainTarget(listed.chains[0].id).trackRole).toBe('main');
  });

  it('deletes a chain device through its chain, never through the track', async () => {
    const { rack, pads, empty } = drumRackWithPads();
    const { bridge, track: t, trackId } = build([rack]);
    const listed = bridge.listDevices(trackId, { includeChains: true })[0];
    await bridge.deleteDevice(listed.chains[1].devices[0].id);
    expect(pads[1].deleted).toEqual([empty]);
    expect(t.deleteDevice).not.toHaveBeenCalled();
    expect(pads[1].devices).toHaveLength(0);
  });

  it('a stale chain device is STALE_REFERENCE on delete, duplicate and read', async () => {
    const { rack, pads } = drumRackWithPads();
    const { bridge, trackId } = build([rack]);
    const listed = bridge.listDevices(trackId, { includeChains: true })[0];
    const id = listed.chains[0].devices[0].id;
    pads[0].devices.length = 0;
    await expect(bridge.deleteDevice(id)).rejects.toMatchObject({ code: 'STALE_REFERENCE' });
    await expect(bridge.duplicateDevice(id)).rejects.toMatchObject({ code: 'STALE_REFERENCE' });
    await expect(bridge.getDeviceParams(id)).rejects.toMatchObject({ code: 'STALE_REFERENCE' });
  });

  it('duplicates through the chain and reports the copy where it landed', async () => {
    const { rack, pads, simpler } = drumRackWithPads();
    pads[0].duplicateDevice = async (original) => {
      const copy = device(sdk.Simpler, 'Simpler');
      copy.sample = { filePath: 'C:\\kits\\kick.wav' };
      pads[0].devices.splice(pads[0].devices.indexOf(original) + 1, 0, copy);
      return copy;
    };
    const { bridge, trackId } = build([rack]);
    const listed = bridge.listDevices(trackId, { includeChains: true })[0];
    const copy = await bridge.duplicateDevice(listed.chains[0].devices[0].id);
    expect(copy).toMatchObject({ name: 'Simpler', type: 'simpler' });
    const after = bridge.listDevices(trackId, { includeChains: true })[0];
    expect(after.chains[0].devices.map((d) => d.id)).toEqual([
      listed.chains[0].devices[0].id,
      copy.id,
    ]);
    expect(pads[0].devices[0]).toBe(simpler);
  });
});

describe('chain mixers through the adapter', () => {
  it('reads volume, panning and sends with parameter references and a BigInt note', async () => {
    const { rack } = drumRackWithPads();
    const { bridge, trackId } = build([rack]);
    const listed = bridge.listDevices(trackId, { includeChains: true })[0];
    const mixerInfo = await bridge.getChainMixer(listed.chains[1].id);
    expect(mixerInfo).toMatchObject({ index: 1, receivingNote: 38 });
    expect(mixerInfo.sends.map((s) => s.sendIndex)).toEqual([0, 1]);
    expect(mixerInfo.volume.id).toMatch(/^lhref_param_/);
    expect(() => JSON.stringify(mixerInfo)).not.toThrow();
  });

  it('writes the chain it names and validates before any setValue', async () => {
    const { rack, pads } = drumRackWithPads();
    const { bridge, trackId } = build([rack]);
    const listed = bridge.listDevices(trackId, { includeChains: true })[0];
    const id = listed.chains[1].id;
    await expect(
      bridge.setChainMixer(id, { volume: 0.4, sends: [{ index: 5, value: 0.1 }] }),
    ).rejects.toMatchObject({ code: 'BAD_INPUT' });
    expect(pads[1].mixer.volume.setValue).not.toHaveBeenCalled();
    const after = await bridge.setChainMixer(id, {
      volume: 0.4,
      sends: [{ index: 1, value: 0.7 }],
    });
    expect(after.volume.value).toBe(0.4);
    expect(after.sends[1].value).toBe(0.7);
    expect(pads[1].mixer.volume.setValue).toHaveBeenCalledWith(0.4);
    expect(pads[0].mixer.volume.setValue).not.toHaveBeenCalled();
  });

  it('a chain deleted while the write runs is STALE_REFERENCE, not an internal failure', async () => {
    const { rack, pads } = drumRackWithPads();
    const { bridge, track: t, trackId } = build([rack]);
    const listed = bridge.listDevices(trackId, { includeChains: true })[0];
    // Live throws a plain Error on a dead handle, and the host wraps it again.
    pads[0].mixer.volume.setValue = vi.fn(async () => {
      t.devices.length = 0;
      throw new Error('object has been deleted');
    });
    await expect(bridge.setChainMixer(listed.chains[0].id, { volume: 0.1 })).rejects.toMatchObject({
      code: 'STALE_REFERENCE',
    });
  });

  it('a stale chain is STALE_REFERENCE for a mixer write', async () => {
    const { rack } = drumRackWithPads();
    const { bridge, track: t, trackId } = build([rack]);
    const listed = bridge.listDevices(trackId, { includeChains: true })[0];
    t.devices.length = 0;
    await expect(bridge.setChainMixer(listed.chains[0].id, { volume: 0.1 })).rejects.toMatchObject({
      code: 'STALE_REFERENCE',
    });
    await expect(bridge.getChainMixer(listed.chains[0].id)).rejects.toMatchObject({
      code: 'STALE_REFERENCE',
    });
  });
});
