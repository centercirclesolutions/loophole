/** live_make_variations, live_double_part and useSelection, over the MCP wire. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ClipId, type ClipSlotId, FakeLiveBridge } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  type Connected,
} from './harness.js';

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

const trackNamed = (live: FakeLiveBridge, name: string) =>
  live.listTracks().find((t) => t.name === name)!;
const entries = (live: FakeLiveBridge, name: string) => live.listClips(trackNamed(live, name).id);
const clips = (live: FakeLiveBridge, name: string) =>
  entries(live, name).flatMap((c) => (c.kind === 'empty' ? [] : [c]));
const emptySlots = (live: FakeLiveBridge, name: string) =>
  entries(live, name).flatMap((c) => (c.kind === 'empty' ? [c.slotId] : []));

interface Variations {
  variations: { clipId: ClipId; slotId: ClipSlotId; name: string; noteCount: number }[];
  kinds: string[];
  seed: number;
  selection?: { sequence: number };
}

async function start(live = FakeLiveBridge.seeded()): Promise<FakeLiveBridge> {
  conn = await connect(live);
  return live;
}
const call = (name: string, args: Record<string, unknown>) => callTool(conn!.client, name, args);

describe('live_make_variations', () => {
  it('fills the slots below, leaves the source alone, and repeats with its seed', async () => {
    const live = await start();
    await live.createScene(-1);
    const source = clips(live, 'Drums')[0]!;
    const before = live.getNotes(source.id);
    const slots = emptySlots(live, 'Drums');
    const res = await call('live_make_variations', { clipId: source.id, count: 2, amount: 0.6 });
    assertNoForbiddenShapes(res);
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as unknown as Variations;
    expect(data.variations.map((v) => v.name)).toEqual(['Beat var 1', 'Beat var 2']);
    expect(data.variations.map((v) => v.slotId)).toEqual(slots);
    // The Drums track has a Drum Rack: no melody by default, so no new pads.
    expect(data.kinds).not.toContain('melody');
    expect(live.getNotes(source.id)).toEqual(before);
    const made = data.variations.map((v) => live.getNotes(v.clipId));
    expect(made[0]).not.toEqual(before);
    expect(made[0]).not.toEqual(made[1]);
    for (const notes of made) for (const n of notes) expect([36, 38]).toContain(n.pitch);
    for (const v of data.variations) {
      expect(live.getClip(v.clipId)).toMatchObject({ color: source.color, looping: true });
    }

    await conn!.close();
    const again = await start(FakeLiveBridge.seeded());
    await again.createScene(-1);
    const repeat = await call('live_make_variations', {
      clipId: clips(again, 'Drums')[0]!.id,
      count: 2,
      amount: 0.6,
      seed: data.seed,
    });
    const rerun = repeat.structuredContent as unknown as Variations;
    expect(rerun.variations.map((v) => again.getNotes(v.clipId))).toEqual(made);
  });

  it('uses the selected clip and the empty slots selected with it', async () => {
    const live = await start();
    const source = clips(live, 'Drums')[0]!;
    const target = emptySlots(live, 'Drums')[0]!;
    const sourceSlot = source.location === 'session' ? source.slotId : target;
    live.recordSelection({
      kind: 'clip-slots',
      menuScope: 'ClipSlotSelection',
      slotIds: [sourceSlot, target],
      unmappedSlots: 0,
    });
    const res = await call('live_make_variations', { useSelection: true, amount: 0.8 });
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as unknown as Variations;
    expect(data.variations.map((v) => v.slotId)).toEqual([target]);
    expect(data.selection).toMatchObject({ sequence: 1 });
  });

  it('writes nothing when slots run out, a slot is taken, or the source is unclear', async () => {
    const live = await start();
    const source = clips(live, 'Drums')[0]!;
    const steps = live.transactionCount;
    const taken = source.location === 'session' ? source.slotId : '';
    const audioSlot = emptySlots(live, 'Vocals')[0]!;
    for (const args of [
      { clipId: source.id, count: 5 },
      { clipId: source.id, slotIds: [taken] },
      { clipId: source.id, slotIds: [audioSlot] },
      {},
      { clipId: source.id, useSelection: true },
      { useSelection: true }, // nothing sent yet
    ]) {
      const res = await call('live_make_variations', args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(resultCode(res)).toBe('BAD_INPUT');
    }
    expect(live.transactionCount).toBe(steps);
  });

  it('deletes the new clips when filling them fails', async () => {
    const live = await start();
    const before = emptySlots(live, 'Drums');
    vi.spyOn(live, 'setNotes').mockRejectedValue(new Error('boom'));
    const res = await call('live_make_variations', { clipId: clips(live, 'Drums')[0]!.id });
    expect(res.isError).toBe(true);
    expect(emptySlots(live, 'Drums')).toEqual(before);
  });
});

describe('live_double_part', () => {
  it('puts only the chosen clip on a new track, an octave down, and leaves the source', async () => {
    const live = await start();
    const [session, arrangement] = clips(live, 'Bass');
    const sourceNotes = [session!, arrangement!].map((c) => live.getNotes(c.id));
    const res = await call('live_double_part', { clipIds: [session!.id] });
    assertNoForbiddenShapes(res);
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as unknown as {
      trackName: string;
      octaves: number;
      clips: { clipId: ClipId; sourceClipId: ClipId }[];
    };
    expect(data).toMatchObject({ trackName: 'Bass -1 oct', octaves: -1, outOfRangeNotes: 0 });
    const copied = clips(live, 'Bass -1 oct');
    expect(copied.map((c) => c.id)).toEqual([data.clips[0]!.clipId]);
    expect(live.getNotes(copied[0]!.id).map((n) => n.pitch)).toEqual([24, 31]);
    expect(clips(live, 'Bass').map((c) => live.getNotes(c.id))).toEqual(sourceNotes);
  });

  it('takes an Arrangement selection: only the clips that overlap it', async () => {
    const live = await start();
    const trackId = trackNamed(live, 'Bass').id;
    const select = (startBeat: number, endBeat: number) =>
      live.recordSelection({
        kind: 'arrangement',
        menuScope: 'MidiTrack.ArrangementSelection',
        startBeat,
        endBeat,
        lanes: [{ trackId }],
        unmappedLanes: 0,
      });
    // The clip runs from beat 0 to 8: a selection that starts where it ends misses it.
    select(8, 12);
    const miss = await call('live_double_part', { useSelection: true });
    expect(resultCode(miss)).toBe('BAD_INPUT');
    select(4, 12);
    const res = await call('live_double_part', { useSelection: true, octaves: 1, trackName: 'Hi' });
    expect(res.isError).toBeFalsy();
    const copied = clips(live, 'Hi');
    expect(copied.map((c) => c.location)).toEqual(['arrangement']);
    expect(live.getNotes(copied[0]!.id)[0]!.pitch).toBe(48);
  });

  it('refuses drums, clips on two tracks and audio before writing', async () => {
    const live = await start(FakeLiveBridge.seeded());
    const steps = live.transactionCount;
    const drums = clips(live, 'Drums')[0]!.id;
    const bass = clips(live, 'Bass')[0]!.id;
    expect(resultCode(await call('live_double_part', { clipIds: [drums] }))).toBe('BAD_INPUT');
    expect(resultCode(await call('live_double_part', { clipIds: [bass, drums] }))).toBe(
      'BAD_INPUT',
    );
    const vocals = clips(live, 'Vocals')[0]!.id;
    expect(resultCode(await call('live_double_part', { clipIds: [vocals] }))).toBe('WRONG_TYPE');
    expect(live.transactionCount).toBe(steps);
  });

  it('deletes the new track when a later step fails', async () => {
    const live = await start();
    const names = live.listTracks().map((t) => t.name);
    vi.spyOn(live, 'setNotes').mockRejectedValue(new Error('boom'));
    const res = await call('live_double_part', { clipIds: [clips(live, 'Bass')[0]!.id] });
    expect(res.isError).toBe(true);
    expect(live.listTracks().map((t) => t.name)).toEqual(names);
  });
});

describe('useSelection on the note tools', () => {
  it('humanize and lock to scale act on the selection, and only when asked', async () => {
    const live = await start();
    const clip = clips(live, 'Bass')[0]!;
    live.recordSelection({ kind: 'clip', menuScope: 'MidiClip', clipId: clip.id });
    const before = live.getNotes(clip.id);
    for (const name of ['live_humanize', 'live_lock_to_scale']) {
      expect(resultCode(await call(name, {}))).toBe('BAD_INPUT');
    }
    expect(live.getNotes(clip.id)).toEqual(before);
    const res = await call('live_humanize', { useSelection: true, seed: 1 });
    expect(res.structuredContent).toMatchObject({ clipCount: 1, selection: { sequence: 1 } });
    expect(live.getNotes(clip.id)).not.toEqual(before);
    const scale = await call('live_lock_to_scale', { useSelection: true, dryRun: true });
    expect(scale.structuredContent).toMatchObject({ clipCount: 1, selection: { sequence: 1 } });
  });

  it('covers a track and a scene, and refuses a deleted clip', async () => {
    const live = await start();
    const track = trackNamed(live, 'Bass').id;
    const scene = live.listScenes()[0]!.id;
    live.recordSelection({ kind: 'track', menuScope: 'MidiTrack', trackId: track });
    const all = await call('live_lock_to_scale', { useSelection: true, dryRun: true });
    expect(all.structuredContent).toMatchObject({ clipCount: 2 });
    live.recordSelection({ kind: 'scene', menuScope: 'Scene', sceneId: scene });
    const row = await call('live_lock_to_scale', { useSelection: true, dryRun: true });
    expect(row.structuredContent).toMatchObject({ clipCount: 2 }); // Beat and Bassline
    const clip = clips(live, 'Bass')[0]!.id;
    live.recordSelection({ kind: 'clip', menuScope: 'MidiClip', clipId: clip });
    await live.deleteClip(clip);
    const gone = await call('live_humanize', { useSelection: true });
    expect(resultCode(gone)).toBe('STALE_REFERENCE');
  });
});
