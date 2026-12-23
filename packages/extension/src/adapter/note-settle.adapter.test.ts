/**
 * Two quick notes writes to one clip, against a fake host that loses the second the way
 * Live 13.0b32 does: the new notes show at first, then the old ones come back.
 */

import { describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => {
  class DataModelObject {
    constructor(id) {
      this.handle = { id };
    }
  }
  class ClipSlot extends DataModelObject {
    clip = null;
  }
  class MidiClip extends DataModelObject {}
  class AudioClip extends DataModelObject {}
  class MidiTrack extends DataModelObject {}
  class AudioTrack extends DataModelObject {}
  return {
    DataModelObject,
    ClipSlot,
    MidiClip,
    AudioClip,
    MidiTrack,
    AudioTrack,
    GridQuantization: {},
  };
});

vi.mock('@ableton-extensions/sdk', () => sdk);

import { confirmNoteWrites } from '@othmanadi/loophole-core';

import { AbletonLiveBridge } from './live-bridge.ableton.js';
import { ReferenceService } from './reference-service.js';

const WINDOW_MS = 25;
const REVERT_MS = 5;

class LossyClip extends sdk.MidiClip {
  name = 'clip';
  lost = 0;
  #notes = [];
  #lastWrite = -Infinity;
  get notes() {
    return this.#notes;
  }
  set notes(next) {
    const previous = this.#notes;
    const now = performance.now();
    this.#notes = next;
    if (now - this.#lastWrite < WINDOW_MS) {
      this.lost += 1;
      setTimeout(() => {
        this.#notes = previous;
      }, REVERT_MS);
    }
    this.#lastWrite = now;
  }
}

function setup(noteSettleMs) {
  const clip = new LossyClip(3n);
  const slot = new sdk.ClipSlot(2n);
  slot.clip = clip;
  const track = new sdk.MidiTrack(1n);
  Object.assign(track, {
    name: 't',
    clipSlots: [slot],
    arrangementClips: [],
    takeLanes: [],
    devices: [],
  });
  track.mixer = { volume: new sdk.DataModelObject(4n) };
  const context = {
    application: {
      song: { tracks: [track], returnTracks: [], mainTrack: track, scenes: [], cuePoints: [] },
    },
    withinTransaction: (operation) => operation(),
    ui: {},
  };
  const references = new ReferenceService(context);
  const bridge = new AbletonLiveBridge(context, references, undefined, noteSettleMs);
  const trackId = references.issueTrack(track, 0, 'track');
  const clipId = bridge.listClips(trackId).find((entry) => entry.kind === 'midi').id;
  return { bridge, clip, clipId };
}

const notes = (pitch) => [{ pitch, startTime: 0, duration: 1, velocity: 100 }];
const pitches = (bridge, clipId) => bridge.getNotes(clipId).map((note) => note.pitch);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('notes writes close together', () => {
  it('without the wait the second write is lost and the read-back does not notice', async () => {
    const { bridge, clip, clipId } = setup(0);
    // Straight to the clip, so the pair is as close as two host calls get.
    clip.notes = notes(60);
    clip.notes = notes(62);
    const check = await confirmNoteWrites(bridge, [{ clipId, notes: notes(62) }]);
    expect(check.rewritten).toEqual([]);
    await pause(REVERT_MS * 4);
    expect(pitches(bridge, clipId)).toEqual([60]);
  });

  it('keeps every one of several queued writes and ends on the last', async () => {
    const { bridge, clip, clipId } = setup();
    await Promise.all([60, 62, 64].map((pitch) => bridge.setNotes(clipId, notes(pitch))));
    await pause(REVERT_MS * 4);
    expect(clip.lost).toBe(0);
    expect(pitches(bridge, clipId)).toEqual([64]);
  });

  it('waits after a transaction that wrote notes, before the next write', async () => {
    const { bridge, clip, clipId } = setup();
    await bridge.transaction(() => Promise.all([bridge.setNotes(clipId, notes(60))]));
    await bridge.setNotes(clipId, notes(62));
    await pause(REVERT_MS * 4);
    expect(clip.lost).toBe(0);
    expect(pitches(bridge, clipId)).toEqual([62]);
  });

  it('recovers a write that came too soon after one made outside Loophole', async () => {
    const { bridge, clip, clipId } = setup();
    clip.notes = notes(60);
    await bridge.setNotes(clipId, notes(62));
    expect(clip.lost).toBe(1);
    const check = await confirmNoteWrites(bridge, [{ clipId, notes: notes(62) }]);
    expect(check.extraUndoSteps).toBe(1);
    await pause(REVERT_MS * 4);
    expect(pitches(bridge, clipId)).toEqual([62]);
  });

  it('does not wait after a write that touched no notes', async () => {
    const { bridge } = setup(5_000);
    const started = performance.now();
    await bridge.transaction(() => Promise.resolve());
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
