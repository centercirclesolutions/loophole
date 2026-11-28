import { describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => {
  class DataModelObject {
    constructor(id) {
      this.handle = { id };
    }
  }
  class Device extends DataModelObject {
    name = 'Device';
  }
  class RackDevice extends Device {
    chains = [];
  }
  class Simpler extends Device {
    sample = null;
  }
  class Sample extends DataModelObject {}
  class Track extends DataModelObject {
    devices = [];
  }
  class MidiTrack extends Track {}
  class AudioTrack extends Track {}
  class ClipSlot extends DataModelObject {}
  class MidiClip extends DataModelObject {}
  class Scene extends DataModelObject {}
  class TakeLane extends DataModelObject {}
  return {
    DataModelObject,
    Device,
    RackDevice,
    Simpler,
    Sample,
    Track,
    MidiTrack,
    AudioTrack,
    ClipSlot,
    MidiClip,
    Scene,
    TakeLane,
  };
});

vi.mock('@ableton-extensions/sdk', () => sdk);

import { simplerIdFromSampleHandle } from './selection.js';

const INVALID = 'Invalid object reference';

function simpler(id, name, sampleId) {
  const device = new sdk.Simpler(id);
  device.name = name;
  device.sample = sampleId === null ? null : new sdk.Sample(sampleId);
  return device;
}

/** A Set with one MIDI track holding `devices`, and a context whose resolver acts as given. */
function setup(devices, resolve) {
  const track = new sdk.MidiTrack(1n);
  track.devices = devices;
  const context = {
    application: {
      song: { tracks: [track], returnTracks: [], mainTrack: new sdk.Track(2n) },
    },
    getObjectFromHandle: resolve,
  };
  const references = {
    issueDeviceAt: (device: { name: string }, locator: readonly number[]) =>
      `dev:${device.name}@${locator.join('.')}`,
  };
  return { context, references };
}

const refuse = () => {
  throw new TypeError(INVALID);
};

describe('simplerIdFromSampleHandle', () => {
  it('matches the resolved sample by identity when the SDK resolves the handle', () => {
    const kick = simpler(10n, 'kick', 11n);
    const { context, references } = setup([kick], () => kick.sample);
    expect(simplerIdFromSampleHandle(context, references, { id: 11n })).toEqual({
      deviceId: 'dev:kick@0.0',
      via: 'object',
      resolveError: null,
    });
  });

  it('falls back to the sample handle id when the SDK refuses the handle', () => {
    const loop = simpler(20n, 'loop', 21n);
    const { context, references } = setup([loop], refuse);
    expect(simplerIdFromSampleHandle(context, references, { id: 21n })).toEqual({
      deviceId: 'dev:loop@0.0',
      via: 'sample-id',
      resolveError: INVALID,
    });
  });

  it('falls back to the Simpler handle id when the click carries the device instead', () => {
    const loop = simpler(20n, 'loop', 21n);
    const { context, references } = setup([loop], refuse);
    expect(simplerIdFromSampleHandle(context, references, { id: 20n })).toEqual({
      deviceId: 'dev:loop@0.0',
      via: 'simpler-id',
      resolveError: INVALID,
    });
  });

  it('prefers a sample id match over a Simpler id match', () => {
    const first = simpler(30n, 'first', 31n);
    const second = simpler(31n, 'second', 32n);
    const { context, references } = setup([second, first], refuse);
    expect(simplerIdFromSampleHandle(context, references, { id: 31n }).deviceId).toBe(
      'dev:first@0.1',
    );
  });

  it('matches a number id against bigint handles', () => {
    const loop = simpler(40n, 'loop', 41n);
    const { context, references } = setup([loop], refuse);
    expect(simplerIdFromSampleHandle(context, references, { id: 41 }).via).toBe('sample-id');
  });

  it('finds a Simpler inside a rack chain', () => {
    const kick = simpler(50n, 'kick', 51n);
    const rack = new sdk.RackDevice(52n);
    rack.name = 'Drum Rack';
    rack.chains = [{ devices: [kick] }];
    const { context, references } = setup([rack], refuse);
    expect(simplerIdFromSampleHandle(context, references, { id: 51n })).toEqual({
      deviceId: 'dev:kick@0.0.0.0',
      via: 'sample-id',
      resolveError: INVALID,
    });
  });

  it('skips empty Simplers and other devices, and reports when nothing matches', () => {
    const empty = simpler(60n, 'empty', null);
    const reverb = new sdk.Device(61n);
    const { context, references } = setup([empty, reverb], refuse);
    expect(simplerIdFromSampleHandle(context, references, { id: 61n })).toEqual({
      deviceId: null,
      via: null,
      resolveError: INVALID,
    });
  });

  it('copes with an argument that is not a handle at all', () => {
    const loop = simpler(70n, 'loop', 71n);
    const { context, references } = setup([loop], refuse);
    expect(simplerIdFromSampleHandle(context, references, undefined).deviceId).toBeNull();
  });
});
