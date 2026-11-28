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
      resolveError: null,
    });
  });

  it('finds a Simpler inside a rack chain', () => {
    const kick = simpler(50n, 'kick', 51n);
    const rack = new sdk.RackDevice(52n);
    rack.name = 'Drum Rack';
    rack.chains = [{ devices: [kick] }];
    const { context, references } = setup([rack], () => kick.sample);
    expect(simplerIdFromSampleHandle(context, references, { id: 51n }).deviceId).toBe(
      'dev:kick@0.0.0.0',
    );
  });

  it('reports the SDK message instead of throwing when the handle is refused', () => {
    // What Live 12.4.25b2 does for the Sample scope: a handle with id 0 the SDK rejects.
    const loop = simpler(20n, 'loop', 21n);
    const { context, references } = setup([loop], refuse);
    expect(simplerIdFromSampleHandle(context, references, { id: 0n })).toEqual({
      deviceId: null,
      resolveError: INVALID,
    });
  });

  it('returns null when no Simpler holds the resolved sample', () => {
    const empty = simpler(60n, 'empty', null);
    const other = simpler(62n, 'other', 63n);
    const reverb = new sdk.Device(61n);
    const stray = new sdk.Sample(64n);
    const { context, references } = setup([empty, reverb, other], () => stray);
    expect(simplerIdFromSampleHandle(context, references, { id: 64n })).toEqual({
      deviceId: null,
      resolveError: null,
    });
  });
});
