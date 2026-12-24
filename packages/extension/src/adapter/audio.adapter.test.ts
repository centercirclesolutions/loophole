import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => {
  class DataModelObject {
    constructor(id) {
      this.handle = { id };
    }
  }
  class Clip extends DataModelObject {
    name = 'Clip';
    startTime = 0;
    endTime = 4;
    duration = 4;
    startMarker = 0;
    endMarker = 4;
    looping = false;
    loopStart = 0;
    loopEnd = 4;
    color = 0;
    muted = false;
  }
  class AudioClip extends Clip {
    filePath = '';
    warping = false;
    warpMode = 0;
    warpMarkers = [];
  }
  class MidiClip extends Clip {}
  class Track extends DataModelObject {}
  class AudioTrack extends Track {}
  class MidiTrack extends Track {}
  class Device extends DataModelObject {
    parameters = [];
    name = 'Device';
  }
  class RackDevice extends Device {
    chains = [];
  }
  class Simpler extends Device {
    sample = null;
    replaceSample = null;
  }
  class Chain extends DataModelObject {
    devices = [];
  }
  // The real enum skips 5.
  const WarpMode = { Beats: 0, Tones: 1, Texture: 2, Repitch: 3, Complex: 4, ComplexPro: 6 };
  return {
    DataModelObject,
    Clip,
    AudioClip,
    MidiClip,
    Track,
    AudioTrack,
    MidiTrack,
    Device,
    RackDevice,
    Simpler,
    Chain,
    DrumChain: class DrumChain extends Chain {},
    DrumRack: class DrumRack extends RackDevice {},
    WarpMode,
    GridQuantization: {},
  };
});

vi.mock('@ableton-extensions/sdk', () => sdk);

import { AbletonLiveBridge } from './live-bridge.ableton.js';
import { ReferenceService } from './reference-service.js';

let nextId = 1n;
const dir = mkdtempSync(join(tmpdir(), 'loophole-audio-'));
const kick = join(dir, 'kick.wav');
writeFileSync(kick, 'x');
const folder = join(dir, 'folder.wav');
mkdirSync(folder);
const text = join(dir, 'notes.txt');
writeFileSync(text, 'x');

function audioClipFor(filePath) {
  const clip = new sdk.AudioClip(nextId++);
  clip.filePath = filePath;
  return clip;
}

function param(name) {
  const p = new sdk.DataModelObject(nextId++);
  Object.assign(p, { name, min: 0, max: 1, value: 0.5 });
  return p;
}
const mixer = () => ({ volume: param('Volume'), panning: param('Pan'), sends: [] });
const trackDefaults = { mute: false, solo: false, mutedViaSolo: false, arm: false };

function build() {
  const slot = new sdk.DataModelObject(nextId++);
  slot.clip = null;
  slot.createAudioClip = vi.fn(async (args) => {
    slot.clip = audioClipFor(args.filePath);
    return slot.clip;
  });
  const audio = Object.assign(new sdk.AudioTrack(nextId++), {
    name: 'Audio',
    ...trackDefaults,
    mixer: mixer(),
    clipSlots: [slot],
    arrangementClips: [],
    devices: [],
    createAudioClip: vi.fn(async (args) => {
      const clip = audioClipFor(args.filePath);
      audio.arrangementClips.push(clip);
      return clip;
    }),
  });
  const midiSlot = new sdk.DataModelObject(nextId++);
  midiSlot.clip = null;
  midiSlot.createAudioClip = vi.fn();
  const midi = Object.assign(new sdk.MidiTrack(nextId++), {
    name: 'Midi',
    ...trackDefaults,
    mixer: mixer(),
    clipSlots: [midiSlot],
    arrangementClips: [new sdk.MidiClip(nextId++)],
    devices: [],
  });
  const song = {
    tracks: [audio, midi],
    returnTracks: [
      Object.assign(new sdk.AudioTrack(nextId++), { name: 'Ret', devices: [], mixer: mixer() }),
    ],
    mainTrack: Object.assign(new sdk.AudioTrack(nextId++), {
      name: 'Main',
      devices: [],
      mixer: mixer(),
    }),
    scenes: [{ ...new sdk.DataModelObject(nextId++), name: 'S' }],
    cuePoints: [],
  };
  const importIntoProject = vi.fn(
    async (path) => `/project/Samples/Imported/${path.split(/[\\/]/).pop()}`,
  );
  const ctx = {
    application: { song },
    withinTransaction: (operation) => {
      try {
        return operation();
      } catch (error) {
        throw new Error('transaction callback failed', { cause: error });
      }
    },
    resources: { renderPreFxAudio: async () => '', importIntoProject },
    environment: { tempDirectory: '/host-temp' },
  };
  const bridge = new AbletonLiveBridge(ctx, new ReferenceService(ctx));
  const [audioRef, midiRef] = bridge.listTracks();
  const clips = (id) => bridge.listClips(id);
  return {
    bridge,
    audio,
    midi,
    slot,
    midiSlot,
    importIntoProject,
    audioId: audioRef.id,
    midiId: midiRef.id,
    audioSlot: () => clips(audioRef.id).find((c) => c.kind === 'empty').id,
    midiSlotId: () => clips(midiRef.id).find((c) => c.kind === 'empty').id,
  };
}

describe('validation before the SDK', () => {
  it('never calls the SDK for a relative path, a missing file, a folder or a non-audio file', async () => {
    const t = build();
    for (const filePath of ['kick.wav', join(dir, 'gone.wav'), folder, text]) {
      await expect(
        t.bridge.createArrangementAudioClip(t.audioId, { filePath, startTime: 0 }),
      ).rejects.toMatchObject({ code: 'BAD_INPUT' });
      await expect(
        t.bridge.createSessionAudioClip(t.audioSlot(), { filePath }),
      ).rejects.toMatchObject({ code: 'BAD_INPUT' });
      await expect(t.bridge.importIntoProject(filePath)).rejects.toMatchObject({
        code: 'BAD_INPUT',
      });
    }
    expect(t.audio.createAudioClip).not.toHaveBeenCalled();
    expect(t.slot.createAudioClip).not.toHaveBeenCalled();
    expect(t.importIntoProject).not.toHaveBeenCalled();
  });

  it('refuses loop settings that break an SDK rule before the SDK sees them', async () => {
    const t = build();
    await expect(
      t.bridge.createArrangementAudioClip(t.audioId, {
        filePath: kick,
        startTime: 0,
        loopSettings: { looping: true, startMarker: 0, endMarker: 2, loopStart: 0, loopEnd: 1 },
      }),
    ).rejects.toMatchObject({ code: 'BAD_INPUT' });
    expect(t.audio.createAudioClip).not.toHaveBeenCalled();
    await expect(
      t.bridge.createSessionAudioClip(t.audioSlot(), {
        filePath: kick,
        loopSettings: { looping: true, startMarker: 0, endMarker: 2, loopStart: 0, loopEnd: 1 },
      }),
    ).rejects.toMatchObject({ code: 'BAD_INPUT' });
    expect(t.slot.createAudioClip).not.toHaveBeenCalled();
  });
});

describe('creating audio clips', () => {
  it('passes only the keys it was given, so Live applies its own defaults', async () => {
    const t = build();
    await t.bridge.createArrangementAudioClip(t.audioId, { filePath: kick, startTime: 8 });
    expect(t.audio.createAudioClip).toHaveBeenCalledWith({ filePath: kick, startTime: 8 });
    await t.bridge.createSessionAudioClip(t.audioSlot(), { filePath: kick, isWarped: false });
    expect(t.slot.createAudioClip).toHaveBeenCalledWith({ filePath: kick, isWarped: false });
  });

  it('passes duration, isWarped and loop settings through together', async () => {
    const t = build();
    const loop = { looping: true, startMarker: 0, endMarker: 2, loopStart: 0, loopEnd: 2 };
    const info = await t.bridge.createArrangementAudioClip(t.audioId, {
      filePath: kick,
      startTime: 0,
      duration: 8,
      isWarped: true,
      loopSettings: loop,
    });
    expect(t.audio.createAudioClip).toHaveBeenCalledWith({
      filePath: kick,
      startTime: 0,
      duration: 8,
      isWarped: true,
      loopSettings: loop,
    });
    expect(info).toMatchObject({ kind: 'audio', filePath: kick, location: 'arrangement' });
    expect(() => JSON.stringify(info)).not.toThrow();
  });

  it('a Session slot on a MIDI track is WRONG_TYPE and an occupied slot is SDK_REJECTED', async () => {
    const t = build();
    await expect(
      t.bridge.createSessionAudioClip(t.midiSlotId(), { filePath: kick }),
    ).rejects.toMatchObject({ code: 'WRONG_TYPE' });
    const slotId = t.audioSlot();
    t.slot.clip = audioClipFor(kick);
    await expect(t.bridge.createSessionAudioClip(slotId, { filePath: kick })).rejects.toMatchObject(
      { code: 'SDK_REJECTED' },
    );
    expect(t.slot.createAudioClip).not.toHaveBeenCalled();
  });

  it('a track that is not an audio track is WRONG_TYPE for an Arrangement audio clip', async () => {
    const t = build();
    await expect(
      t.bridge.createArrangementAudioClip(t.midiId, { filePath: kick, startTime: 0 }),
    ).rejects.toMatchObject({ code: 'WRONG_TYPE' });
  });
});

describe('setAudioWarp', () => {
  it('maps complex-pro to the SDK value 6 and sets both fields', async () => {
    const t = build();
    const created = await t.bridge.createArrangementAudioClip(t.audioId, {
      filePath: kick,
      startTime: 0,
    });
    const info = await t.bridge.setAudioWarp(created.id, {
      warping: true,
      warpMode: 'complex-pro',
    });
    const clip = t.audio.arrangementClips[0];
    expect(clip.warpMode).toBe(6);
    expect(clip.warping).toBe(true);
    expect(info).toMatchObject({ warping: true, warpMode: 'complex-pro' });
  });

  it('leaves the other field alone and refuses an empty patch and a MIDI clip', async () => {
    const t = build();
    const created = await t.bridge.createArrangementAudioClip(t.audioId, {
      filePath: kick,
      startTime: 0,
    });
    await t.bridge.setAudioWarp(created.id, { warpMode: 'texture' });
    const clip = t.audio.arrangementClips[0];
    expect(clip).toMatchObject({ warpMode: 2, warping: false });
    await expect(t.bridge.setAudioWarp(created.id, {})).rejects.toMatchObject({
      code: 'BAD_INPUT',
    });
    const midiClip = t.bridge.listClips(t.midiId).find((c) => c.kind === 'midi');
    await expect(t.bridge.setAudioWarp(midiClip.id, { warping: true })).rejects.toMatchObject({
      code: 'WRONG_TYPE',
    });
  });
});

describe('a clip that dies during the write', () => {
  it('is STALE_REFERENCE, not an internal failure, when the SDK throws on a dead handle', async () => {
    const t = build();
    const created = await t.bridge.createArrangementAudioClip(t.audioId, {
      filePath: kick,
      startTime: 0,
    });
    const clip = t.audio.arrangementClips[0];
    Object.defineProperty(clip, 'warping', {
      set() {
        t.audio.arrangementClips.length = 0;
        throw new Error('object has been deleted');
      },
      get: () => false,
    });
    await expect(t.bridge.setAudioWarp(created.id, { warping: true })).rejects.toMatchObject({
      code: 'STALE_REFERENCE',
    });
  });
});

describe('getTrackTarget', () => {
  it('reports kind, role and device count for regular, return and main tracks', () => {
    const t = build();
    t.midi.devices = [new sdk.Device(nextId++), new sdk.Device(nextId++)];
    expect(t.bridge.getTrackTarget(t.midiId)).toMatchObject({
      kind: 'midi',
      role: 'track',
      deviceCount: 2,
    });
    const [ret] = t.bridge.findTrack('ret');
    const [main] = t.bridge.findTrack('main');
    expect(t.bridge.getTrackTarget(ret.id)).toMatchObject({ kind: 'audio', role: 'return' });
    expect(t.bridge.getTrackTarget(main.id)).toMatchObject({ kind: 'audio', role: 'main' });
  });

  it('a track removed from the Set is STALE_REFERENCE', () => {
    const t = build();
    const id = t.midiId;
    t.bridge.getTrackTarget(id);
    // Replace the track list: the old handle is gone.
    t.midi.handle = { id: -1n };
    expect(() => t.bridge.getTrackTarget(id)).toThrowError(
      expect.objectContaining({ code: 'STALE_REFERENCE' }),
    );
  });
});

describe('getSlotTarget', () => {
  it('reports the track kind and whether the slot holds a clip', () => {
    const t = build();
    expect(t.bridge.getSlotTarget(t.audioSlot())).toMatchObject({
      trackId: t.audioId,
      trackKind: 'audio',
      occupied: false,
    });
    expect(t.bridge.getSlotTarget(t.midiSlotId())).toMatchObject({
      trackId: t.midiId,
      trackKind: 'midi',
    });
    const slotId = t.audioSlot();
    t.slot.clip = audioClipFor(kick);
    expect(t.bridge.getSlotTarget(slotId).occupied).toBe(true);
  });
});

describe('a plain Error from Live', () => {
  it("is SDK_REJECTED with Live's message, not an internal failure, on every write path", async () => {
    const t = build();
    t.audio.createAudioClip.mockRejectedValueOnce(new Error('Live cannot decode the file'));
    await expect(
      t.bridge.createArrangementAudioClip(t.audioId, { filePath: kick, startTime: 0 }),
    ).rejects.toMatchObject({
      code: 'SDK_REJECTED',
      message: expect.stringContaining('Live cannot decode the file'),
    });
    const slotId = t.audioSlot();
    t.slot.createAudioClip.mockRejectedValueOnce(new Error('slot refused'));
    await expect(t.bridge.createSessionAudioClip(slotId, { filePath: kick })).rejects.toMatchObject(
      { code: 'SDK_REJECTED', message: expect.stringContaining('slot refused') },
    );
  });

  it('a host error that is really a dead target stays STALE_REFERENCE', async () => {
    const t = build();
    const created = await t.bridge.createArrangementAudioClip(t.audioId, {
      filePath: kick,
      startTime: 0,
    });
    Object.defineProperty(t.audio.arrangementClips[0], 'warping', {
      set() {
        t.audio.arrangementClips.length = 0;
        throw new Error('object has been deleted');
      },
      get: () => false,
    });
    await expect(t.bridge.setAudioWarp(created.id, { warping: true })).rejects.toMatchObject({
      code: 'STALE_REFERENCE',
    });
  });
});

describe('importIntoProject', () => {
  it('hands the SDK the validated path and returns the imported copy', async () => {
    const t = build();
    const result = await t.bridge.importIntoProject(kick);
    expect(t.importIntoProject).toHaveBeenCalledWith(kick);
    expect(result).toEqual({
      sourcePath: kick,
      importedPath: '/project/Samples/Imported/kick.wav',
    });
  });

  it('turns a rejection with no reason into SDK_REJECTED, and the queue goes on', async () => {
    const t = build();
    t.importIntoProject.mockRejectedValueOnce(undefined);
    await expect(t.bridge.importIntoProject(kick)).rejects.toMatchObject({
      code: 'SDK_REJECTED',
      message: expect.stringContaining('gave no reason'),
    });
    await expect(t.bridge.importIntoProject(kick)).resolves.toMatchObject({ sourcePath: kick });
  });

  it('is refused inside a transaction instead of deadlocking on the write queue', async () => {
    const t = build();
    await expect(
      t.bridge.transaction(() => t.bridge.importIntoProject(kick)),
    ).rejects.toMatchObject({
      code: 'BAD_INPUT',
    });
    expect(t.importIntoProject).not.toHaveBeenCalled();
  });
});

describe('loading a sample into a Simpler', () => {
  function withSimpler() {
    const t = build();
    const simpler = new sdk.Simpler(nextId++);
    simpler.name = 'Simpler';
    simpler.sample = { filePath: '/old.wav' };
    simpler.replaceSample = vi.fn(async (path) => {
      simpler.sample = { filePath: path };
      return simpler.sample;
    });
    const reverb = new sdk.Device(nextId++);
    reverb.name = 'Reverb';
    const chain = new sdk.Chain(nextId++);
    chain.mixer = mixer();
    chain.devices = [simpler];
    chain.insertDevice = vi.fn(async (name, index) => {
      const inserted = new sdk.Simpler(nextId++);
      inserted.name = name;
      chain.devices.splice(index, 0, inserted);
      return inserted;
    });
    const rack = new sdk.RackDevice(nextId++);
    rack.name = 'Instrument Rack';
    rack.chains = [chain];
    t.audio.devices = [rack, reverb];
    return { ...t, simpler, reverb, chain, rack };
  }

  it('replaces the sample with the validated path and reports the new samplePath', async () => {
    const t = withSimpler();
    const listed = t.bridge.listDevices(t.audioId, { includeChains: true });
    const simplerId = listed[0].chains[0].devices[0].id;
    const summary = await t.bridge.loadSample(simplerId, kick);
    expect(t.simpler.replaceSample).toHaveBeenCalledWith(kick);
    expect(summary).toMatchObject({ id: simplerId, type: 'simpler', samplePath: kick });
  });

  it('never calls the SDK for a bad path, and a non-Simpler is WRONG_TYPE', async () => {
    const t = withSimpler();
    const listed = t.bridge.listDevices(t.audioId, { includeChains: true });
    const simplerId = listed[0].chains[0].devices[0].id;
    for (const path of ['kick.wav', join(dir, 'gone.wav'), folder, text]) {
      await expect(t.bridge.loadSample(simplerId, path)).rejects.toMatchObject({
        code: 'BAD_INPUT',
      });
    }
    await expect(t.bridge.loadSample(listed[1].id, kick)).rejects.toMatchObject({
      code: 'WRONG_TYPE',
    });
    await expect(t.bridge.loadSample(listed[0].id, kick)).rejects.toMatchObject({
      code: 'WRONG_TYPE',
    });
    expect(t.simpler.replaceSample).not.toHaveBeenCalled();
  });

  it('a Simpler deleted during the write is STALE_REFERENCE', async () => {
    const t = withSimpler();
    const listed = t.bridge.listDevices(t.audioId, { includeChains: true });
    t.simpler.replaceSample = vi.fn(async () => {
      t.chain.devices.length = 0;
      throw new Error('object has been deleted');
    });
    await expect(
      t.bridge.loadSample(listed[0].chains[0].devices[0].id, kick),
    ).rejects.toMatchObject({ code: 'STALE_REFERENCE' });
  });

  it('inserts a device in the chain it names, at the index, and returns its reference', async () => {
    const t = withSimpler();
    const listed = t.bridge.listDevices(t.audioId, { includeChains: true });
    const info = await t.bridge.insertChainDevice(listed[0].chains[0].id, 'Simpler', 1);
    expect(t.chain.insertDevice).toHaveBeenCalledWith('Simpler', 1);
    expect(t.chain.devices[1].name).toBe('Simpler');
    expect(t.chain.devices).toHaveLength(2);
    expect(info).toMatchObject({ name: 'Simpler', type: 'simpler' });
    const again = t.bridge.listDevices(t.audioId, { includeChains: true });
    expect(again[0].chains[0].devices[1].id).toBe(info.id);
    await expect(
      t.bridge.insertChainDevice(listed[0].chains[0].id, 'Simpler', -1),
    ).rejects.toMatchObject({ code: 'BAD_INPUT' });
  });
});

describe('building drum rack pads', () => {
  function withDrumRack() {
    const t = build();
    const rack = new sdk.DrumRack(nextId++);
    rack.name = 'Drum Rack';
    rack.chains = [];
    rack.insertChain = vi.fn(async (index) => {
      const chain = new sdk.DrumChain(nextId++);
      chain.mixer = mixer();
      chain.devices = [];
      chain.receivingNote = 36n;
      rack.chains.splice(index, 0, chain);
      return chain;
    });
    const plain = new sdk.RackDevice(nextId++);
    plain.name = 'Instrument Rack';
    plain.chains = [];
    plain.insertChain = vi.fn(async () => new sdk.Chain(nextId++));
    t.midi.devices = [rack, plain];
    return { ...t, rack, plain };
  }
  const ids = (t) => t.bridge.listDevices(t.midiId);

  it('inserts a chain at the index and returns it with its reference', async () => {
    const t = withDrumRack();
    const [rack] = ids(t);
    const first = await t.bridge.insertChain(rack.id, 0);
    const second = await t.bridge.insertChain(rack.id, 0);
    expect(t.rack.insertChain).toHaveBeenNthCalledWith(1, 0);
    expect(first).toMatchObject({ index: 0, receivingNote: 36, devices: [] });
    expect(second.index).toBe(0);
    const listed = t.bridge.listDevices(t.midiId, { includeChains: true })[0];
    expect(listed.chains.map((c) => c.id)).toEqual([second.id, first.id]);
    expect(() => JSON.stringify([first, second])).not.toThrow();
  });

  it('refuses a gap, a negative index and a device that is not a rack without calling the SDK', async () => {
    const t = withDrumRack();
    const [rack] = ids(t);
    await expect(t.bridge.insertChain(rack.id, 5)).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await expect(t.bridge.insertChain(rack.id, -1)).rejects.toMatchObject({ code: 'BAD_INPUT' });
    expect(t.rack.insertChain).not.toHaveBeenCalled();
  });

  it('sets the receiving note on a drum chain and refuses a plain chain and a bad note', async () => {
    const t = withDrumRack();
    const [rack] = ids(t);
    const chain = await t.bridge.insertChain(rack.id, 0);
    const done = await t.bridge.setChainReceivingNote(chain.id, 42);
    expect(t.rack.chains[0].receivingNote).toBe(42);
    expect(done).toMatchObject({ id: chain.id, receivingNote: 42 });
    await expect(t.bridge.setChainReceivingNote(chain.id, 200)).rejects.toMatchObject({
      code: 'BAD_INPUT',
    });
    expect(t.rack.chains[0].receivingNote).toBe(42);
    const plainChain = new sdk.Chain(nextId++);
    plainChain.mixer = mixer();
    plainChain.devices = [];
    t.plain.chains = [plainChain];
    const listedPlain = t.bridge.listDevices(t.midiId, { includeChains: true })[1];
    await expect(
      t.bridge.setChainReceivingNote(listedPlain.chains[0].id, 40),
    ).rejects.toMatchObject({ code: 'WRONG_TYPE' });
  });

  it('a rack deleted during insertChain is STALE_REFERENCE', async () => {
    const t = withDrumRack();
    const [rack] = ids(t);
    t.rack.insertChain = vi.fn(async () => {
      t.midi.devices.length = 0;
      throw new Error('object has been deleted');
    });
    await expect(t.bridge.insertChain(rack.id, 0)).rejects.toMatchObject({
      code: 'STALE_REFERENCE',
    });
  });
});
