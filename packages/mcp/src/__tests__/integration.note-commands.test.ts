/** live_humanize and live_lock_to_scale: the two clip menu commands as tools, over the MCP wire. */

import { afterEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge, type NoteDTO } from '@othmanadi/loophole-core';

import { seededRandom } from '../tools/clips/humanize.tool.js';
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

/** The clips (not empty slots) on the seeded track called `name`. */
function clipsOn(live: FakeLiveBridge, name: string) {
  const track = live.listTracks().find((t) => t.name === name)!;
  return live.listClips(track.id).flatMap((clip) => (clip.kind === 'empty' ? [] : [clip]));
}

const STIFF: readonly NoteDTO[] = [
  { pitch: 60, startTime: 0, duration: 0.5, velocity: 100 },
  { pitch: 62, startTime: 0.25, duration: 0.5, velocity: 100 },
  { pitch: 64, startTime: 0.5, duration: 0.5, velocity: 100 },
  { pitch: 65, startTime: 0.75, duration: 0.5, velocity: 100 },
];

/** C#, C and F#: two notes off C major, each one semitone from two scale notes. */
const OFF_SCALE: readonly NoteDTO[] = [
  { pitch: 61, startTime: 0, duration: 1, velocity: 100 },
  { pitch: 60, startTime: 1, duration: 1, velocity: 100 },
  { pitch: 66, startTime: 2, duration: 1, velocity: 100 },
];

describe('seededRandom', () => {
  it('repeats for one seed, differs for another, and stays in [0, 1)', () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    const c = seededRandom(8);
    const first = Array.from({ length: 200 }, () => a());
    expect(Array.from({ length: 200 }, () => b())).toEqual(first);
    expect(Array.from({ length: 200 }, () => c())).not.toEqual(first);
    expect(first.every((x) => x >= 0 && x < 1)).toBe(true);
  });
});

describe('live_humanize', () => {
  it('moves the notes in one write and repeats exactly with the returned seed', async () => {
    const live = FakeLiveBridge.withOneMidiClip(STIFF);
    conn = await connect(live);
    const clipId = live.firstClipId;
    const steps = live.transactionCount;
    const res = await callTool(conn.client, 'live_humanize', { clipIds: [clipId], strength: 0.5 });
    assertNoForbiddenShapes(res);
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as { seed: number; noteCount: number; written: boolean };
    expect(data).toMatchObject({ clipCount: 1, noteCount: 4, written: true, strength: 0.5 });
    expect(live.transactionCount).toBe(steps + 1);
    const once = live.getNotes(clipId);
    expect(once).not.toEqual(STIFF);
    // At strength 0.5 on a 1/16 grid a start moves at most 0.125 beats, a velocity at most 32.
    for (const [i, note] of once.entries()) {
      expect(Math.abs(note.startTime - STIFF[i]!.startTime)).toBeLessThanOrEqual(0.125 + 1e-9);
      expect(Math.abs(note.velocity! - 100)).toBeLessThanOrEqual(32);
      expect(note.duration).toBe(0.5);
      expect(note.pitch).toBe(STIFF[i]!.pitch);
    }

    const again = FakeLiveBridge.withOneMidiClip(STIFF);
    await conn.close();
    conn = await connect(again);
    await callTool(conn.client, 'live_humanize', {
      clipIds: [again.firstClipId],
      strength: 0.5,
      seed: data.seed,
    });
    expect(again.getNotes(again.firstClipId)).toEqual(once);
  });

  it('writes nothing at strength 0', async () => {
    const live = FakeLiveBridge.withOneMidiClip(STIFF);
    conn = await connect(live);
    const steps = live.transactionCount;
    const res = await callTool(conn.client, 'live_humanize', {
      clipIds: [live.firstClipId],
      strength: 0,
    });
    expect(res.structuredContent).toMatchObject({ written: false });
    expect(live.transactionCount).toBe(steps);
    expect(live.getNotes(live.firstClipId)).toEqual(STIFF);
  });

  it('refuses an audio clip in the list and leaves the MIDI clip untouched', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const beat = clipsOn(live, 'Drums')[0]!;
    const vox = clipsOn(live, 'Vocals').find((clip) => clip.name === 'Vox Take')!;
    const before = live.getNotes(beat.id);
    const steps = live.transactionCount;
    const res = await callTool(conn.client, 'live_humanize', { clipIds: [beat.id, vox.id] });
    expect(resultCode(res)).toBe('WRONG_TYPE');
    expect(live.transactionCount).toBe(steps);
    expect(live.getNotes(beat.id)).toEqual(before);
  });

  it('refuses the same clip twice', async () => {
    const live = FakeLiveBridge.withOneMidiClip(STIFF);
    conn = await connect(live);
    const id = live.firstClipId;
    const res = await callTool(conn.client, 'live_humanize', { clipIds: [id, id] });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('Give each clip reference once');
    expect(live.transactionCount).toBe(0);
  });
});

describe('live_lock_to_scale', () => {
  it('moves the off-scale notes onto the Set scale in one write, a tie going up', async () => {
    const live = FakeLiveBridge.withOneMidiClip(OFF_SCALE);
    conn = await connect(live);
    const steps = live.transactionCount;
    const res = await callTool(conn.client, 'live_lock_to_scale', {
      clipIds: [live.firstClipId],
    });
    assertNoForbiddenShapes(res);
    expect(res.structuredContent).toMatchObject({
      movedCount: 2,
      noteCount: 3,
      mode: 'nearest',
      written: true,
      scale: { rootNote: 0, scaleName: 'Major', label: 'C Major', scaleMode: true },
    });
    expect(live.transactionCount).toBe(steps + 1);
    expect(live.getNotes(live.firstClipId).map((note) => note.pitch)).toEqual([62, 60, 67]);
  });

  it('goes down with mode down', async () => {
    const live = FakeLiveBridge.withOneMidiClip(OFF_SCALE);
    conn = await connect(live);
    await callTool(conn.client, 'live_lock_to_scale', {
      clipIds: [live.firstClipId],
      mode: 'down',
    });
    expect(live.getNotes(live.firstClipId).map((note) => note.pitch)).toEqual([60, 60, 65]);
  });

  it('counts without writing on a dry run, and writes nothing when every note is in scale', async () => {
    const live = FakeLiveBridge.withOneMidiClip(OFF_SCALE);
    conn = await connect(live);
    const dry = await callTool(conn.client, 'live_lock_to_scale', {
      clipIds: [live.firstClipId],
      dryRun: true,
    });
    expect(dry.structuredContent).toMatchObject({ dryRun: true, movedCount: 2, written: false });
    expect(live.transactionCount).toBe(0);
    expect(live.getNotes(live.firstClipId)).toEqual(OFF_SCALE);

    await callTool(conn.client, 'live_lock_to_scale', { clipIds: [live.firstClipId] });
    const steps = live.transactionCount;
    const second = await callTool(conn.client, 'live_lock_to_scale', {
      clipIds: [live.firstClipId],
    });
    expect(second.structuredContent).toMatchObject({ movedCount: 0, written: false });
    expect(live.transactionCount).toBe(steps);
  });

  it('refuses an audio clip before any write', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const vox = clipsOn(live, 'Vocals').find((clip) => clip.name === 'Vox Take')!;
    const res = await callTool(conn.client, 'live_lock_to_scale', { clipIds: [vox.id] });
    expect(resultCode(res)).toBe('WRONG_TYPE');
    expect(live.transactionCount).toBe(0);
  });
});
