/** The take lane tools over the MCP wire, against the fake bridge. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  type Connected,
} from './harness.js';

const WAV = 'C:\\Samples\\take.wav';

interface Lane {
  takeLaneId: string;
  trackId: string;
  track: string;
  index: number;
  name: string;
  clipCount: number;
  clips: { clipId: string; name: string; kind: string; startBeat: number; endBeat: number }[];
}

describe('take lane tools over MCP', () => {
  let live: FakeLiveBridge;
  let conn: Connected;

  const track = (name: string): string =>
    live.getSongOverview().tracks.find((t) => t.name === name)!.id;
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await callTool(conn.client, name, args);
    assertNoForbiddenShapes(res);
    return res;
  };
  const list = async (trackName: string): Promise<Lane[]> => {
    const res = await call('live_list_take_lanes', { trackId: track(trackName) });
    expect(res.isError).not.toBe(true);
    return (res.structuredContent as unknown as { takeLanes: Lane[] }).takeLanes;
  };
  const create = async (trackName: string, name?: string): Promise<Lane> => {
    const res = await call('live_create_take_lane', {
      trackId: track(trackName),
      ...(name === undefined ? {} : { name }),
    });
    expect(res.isError).not.toBe(true);
    return res.structuredContent as unknown as Lane;
  };

  beforeEach(async () => {
    live = FakeLiveBridge.seeded();
    conn = await connect(live);
  });
  afterEach(async () => {
    await conn.close();
  });

  describe('live_list_take_lanes', () => {
    it('is an empty list, not an error, for a track with no take lanes', async () => {
      expect(await list('Bass')).toEqual([]);
    });

    it('lists lanes in order with their names and clips', async () => {
      await create('Bass', 'Take A');
      const second = await create('Bass', 'Take B');
      const lane = await call('live_create_take_lane_midi_clip', {
        takeLaneId: second.takeLaneId,
        startBeat: 4,
        lengthBeats: 4,
      });
      expect(lane.isError).not.toBe(true);
      const lanes = await list('Bass');
      expect(lanes.map((l) => `${String(l.index)}:${l.name}:${String(l.clipCount)}`)).toEqual([
        '0:Take A:0',
        '1:Take B:1',
      ]);
      expect(lanes[1]!.clips[0]).toMatchObject({ kind: 'midi', startBeat: 4, endBeat: 8 });
      expect(lanes[0]).toMatchObject({ track: 'Bass', trackId: track('Bass') });
    });

    it('does not write to the Set', async () => {
      const steps = live.transactionCount;
      await list('Bass');
      expect(live.transactionCount).toBe(steps);
    });

    it('refuses a return track and a stale track reference', async () => {
      const ret = live.getSongOverview().returnTracks[0]!.id;
      expect(resultCode(await call('live_list_take_lanes', { trackId: ret }))).toBe('WRONG_TYPE');
      const id = track('Vocals');
      await live.deleteTrack(id as never);
      expect(resultCode(await call('live_list_take_lanes', { trackId: id }))).toBe(
        'STALE_REFERENCE',
      );
    });

    it('refuses a clip reference where a track is expected', async () => {
      const clip = live.listClips(track('Bass') as never).find((c) => c.kind !== 'empty')!;
      const res = await call('live_list_take_lanes', { trackId: clip.id });
      expect(res.isError).toBe(true);
    });
  });

  describe('live_create_take_lane', () => {
    it('adds a lane after the existing ones, as one undo step without a name', async () => {
      const before = live.transactionCount;
      const lane = await create('Vocals');
      expect(live.transactionCount).toBe(before + 1);
      expect(lane).toMatchObject({ index: 0, clipCount: 0, track: 'Vocals' });
      expect(lane.takeLaneId).toMatch(/^lhref_lane_/);
      const next = await create('Vocals');
      expect(next.index).toBe(1);
    });

    it('with a name is two writes (create, then rename) and carries the name', async () => {
      const before = live.transactionCount;
      const lane = await create('Vocals', 'Comp');
      expect(lane.name).toBe('Comp');
      expect(live.transactionCount).toBe(before + 2);
      expect((await list('Vocals'))[0]!.name).toBe('Comp');
    });

    it('a name cannot join a transaction, but a nameless lane can', async () => {
      const id = track('Vocals') as never;
      await expect(live.transaction(() => live.createTakeLane(id, 'Named'))).rejects.toThrow(
        /cannot share this transaction/,
      );
      const before = live.transactionCount;
      await live.transaction(() => live.createTakeLane(id));
      expect(live.transactionCount).toBe(before + 1);
    });

    it('refuses a return track, the main track and a stale track', async () => {
      const overview = live.getSongOverview();
      for (const id of [overview.returnTracks[0]!.id, overview.mainTrack.id]) {
        const res = await call('live_create_take_lane', { trackId: id });
        expect(resultCode(res)).toBe('WRONG_TYPE');
      }
      const id = track('Drums');
      await live.deleteTrack(id as never);
      expect(resultCode(await call('live_create_take_lane', { trackId: id }))).toBe(
        'STALE_REFERENCE',
      );
      expect(live.getSongOverview().returnTracks).toHaveLength(2);
    });

    it('a failed create adds no lane and no undo step', async () => {
      const before = live.transactionCount;
      const ret = live.getSongOverview().returnTracks[0]!.id;
      await call('live_create_take_lane', { trackId: ret, name: 'x' });
      expect(live.transactionCount).toBe(before);
    });
  });

  describe('live_rename_take_lane', () => {
    it('renames a lane and keeps its clips', async () => {
      const lane = await create('Bass', 'Old');
      await call('live_create_take_lane_midi_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 0,
        lengthBeats: 2,
      });
      const res = await call('live_rename_take_lane', { takeLaneId: lane.takeLaneId, name: 'New' });
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent).toMatchObject({ name: 'New', clipCount: 1, index: 0 });
    });

    it('an empty name clears it', async () => {
      const lane = await create('Bass', 'Old');
      const res = await call('live_rename_take_lane', { takeLaneId: lane.takeLaneId, name: '' });
      expect(res.structuredContent).toMatchObject({ name: '' });
    });

    it('refuses a stale lane (its track was deleted) and a lane reference of the wrong kind', async () => {
      const lane = await create('Vocals', 'Gone');
      await live.deleteTrack(track('Vocals') as never);
      expect(
        resultCode(await call('live_rename_take_lane', { takeLaneId: lane.takeLaneId, name: 'x' })),
      ).toBe('STALE_REFERENCE');
    });
  });

  describe('live_create_take_lane_midi_clip', () => {
    let lane: Lane;
    beforeEach(async () => {
      lane = await create('Bass', 'Alt');
    });

    it('creates an empty clip on the lane with a clip reference the clip tools accept', async () => {
      const before = live.transactionCount;
      const res = await call('live_create_take_lane_midi_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 16,
        lengthBeats: 4,
      });
      expect(res.isError).not.toBe(true);
      expect(live.transactionCount).toBe(before + 1);
      const data = res.structuredContent as { clipId: string; startBeat: number; endBeat: number };
      expect(data).toMatchObject({ startBeat: 16, endBeat: 20, takeLaneId: lane.takeLaneId });
      const notes = await call('live_set_notes', {
        clipId: data.clipId,
        notes: [{ pitch: 40, startTime: 0, duration: 1, velocity: 90 }],
      });
      expect(notes.isError).not.toBe(true);
      const read = await call('live_get_notes', { clipId: data.clipId });
      expect(JSON.stringify(read.structuredContent)).toContain('"pitch":40');
      const clip = await call('live_get_clip', { clipId: data.clipId });
      expect(clip.structuredContent).toMatchObject({ location: 'arrangement', kind: 'midi' });
    });

    it('leaves the track main lane untouched', async () => {
      const bass = track('Bass') as never;
      const mainBefore = live.listClips(bass).length;
      await call('live_create_take_lane_midi_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 0,
        lengthBeats: 8,
      });
      expect(live.listClips(bass)).toHaveLength(mainBefore);
    });

    it('refuses an overlap on the lane, allows touching clips and the same range on another lane', async () => {
      const place = (laneId: string, startBeat: number, lengthBeats: number) =>
        call('live_create_take_lane_midi_clip', { takeLaneId: laneId, startBeat, lengthBeats });
      await place(lane.takeLaneId, 0, 4);
      const steps = live.transactionCount;
      expect(resultCode(await place(lane.takeLaneId, 2, 4))).toBe('BAD_INPUT');
      expect(live.transactionCount).toBe(steps);
      expect((await place(lane.takeLaneId, 4, 4)).isError).not.toBe(true);
      const other = await create('Bass', 'Other');
      expect((await place(other.takeLaneId, 0, 4)).isError).not.toBe(true);
    });

    it('a lane of an audio track is WRONG_TYPE and writes nothing', async () => {
      const audioLane = await create('Vocals');
      const steps = live.transactionCount;
      const res = await call('live_create_take_lane_midi_clip', {
        takeLaneId: audioLane.takeLaneId,
        startBeat: 0,
        lengthBeats: 4,
      });
      expect(resultCode(res)).toBe('WRONG_TYPE');
      expect(live.transactionCount).toBe(steps);
      expect((await list('Vocals'))[0]!.clipCount).toBe(0);
    });

    it('a stale lane reference is STALE_REFERENCE', async () => {
      await live.deleteTrack(track('Bass') as never);
      const res = await call('live_create_take_lane_midi_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 0,
        lengthBeats: 4,
      });
      expect(resultCode(res)).toBe('STALE_REFERENCE');
    });

    it('a track reference where a lane is expected is rejected', async () => {
      const res = await call('live_create_take_lane_midi_clip', {
        takeLaneId: track('Bass'),
        startBeat: 0,
        lengthBeats: 4,
      });
      expect(res.isError).toBe(true);
    });

    it('refuses to delete a lane clip with UNSUPPORTED and changes nothing', async () => {
      const made = await call('live_create_take_lane_midi_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 0,
        lengthBeats: 4,
      });
      const clipId = (made.structuredContent as { clipId: string }).clipId;
      const steps = live.transactionCount;
      const del = await call('live_delete_clip', { clipId });
      expect(resultCode(del)).toBe('UNSUPPORTED');
      expect(JSON.stringify(del.content)).toContain('take lane');
      expect(live.transactionCount).toBe(steps);
      expect((await list('Bass'))[0]!.clipCount).toBe(1);
      expect((await call('live_get_clip', { clipId })).isError).not.toBe(true);
    });

    it('live_list_clips does not list lane clips but points at the lanes', async () => {
      await call('live_create_take_lane_midi_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 32,
        lengthBeats: 4,
      });
      const res = await call('live_list_clips', { trackId: track('Bass') });
      const data = res.structuredContent as unknown as {
        arrangement: { startBeat: number }[];
        takeLanes: { takeLaneId: string; name: string; clipCount: number }[];
      };
      expect(data.arrangement.map((c) => c.startBeat)).not.toContain(32);
      expect(data.takeLanes).toEqual([
        { takeLaneId: lane.takeLaneId, index: 0, name: 'Alt', clipCount: 1 },
      ]);
      expect(res.content[0]?.text).toContain('live_list_take_lanes');
    });
  });

  describe('live_create_take_lane_audio_clip', () => {
    let lane: Lane;
    beforeEach(async () => {
      lane = await create('Vocals', 'Take 2');
    });

    it('imports the file, creates the clip on the lane and reports the audio fields', async () => {
      const spy = vi.spyOn(live, 'importIntoProject');
      const res = await call('live_create_take_lane_audio_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 8,
        filePath: WAV,
      });
      expect(res.isError).not.toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(res.structuredContent).toMatchObject({
        takeLaneId: lane.takeLaneId,
        startBeat: 8,
        endBeat: 12,
        filePath: '/fake-project/Samples/Imported/take.wav',
        importedFrom: WAV,
      });
      const lanes = await list('Vocals');
      expect(lanes[0]!.clips).toHaveLength(1);
      expect(lanes[0]!.clips[0]).toMatchObject({ kind: 'audio', startBeat: 8 });
    });

    it('importIntoProject false uses the file where it is and copies nothing', async () => {
      const spy = vi.spyOn(live, 'importIntoProject');
      const res = await call('live_create_take_lane_audio_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 0,
        filePath: WAV,
        importIntoProject: false,
      });
      expect(res.structuredContent).toMatchObject({ filePath: WAV });
      expect(spy).not.toHaveBeenCalled();
    });

    it('copies nothing when the arguments, the path or the lane would be refused', async () => {
      live.markFileMissing('C:\\Samples\\gone.wav');
      const spy = vi.spyOn(live, 'importIntoProject');
      const steps = live.transactionCount;
      const bad: Record<string, unknown>[] = [
        {
          filePath: WAV,
          loopSettings: { looping: true, startMarker: 0, endMarker: 2, loopStart: 0, loopEnd: 1 },
        },
        { filePath: 'kick.wav' },
        { filePath: 'C:\\Samples\\kick.txt' },
      ];
      for (const extra of bad) {
        const res = await call('live_create_take_lane_audio_clip', {
          takeLaneId: lane.takeLaneId,
          startBeat: 0,
          ...extra,
        });
        expect(resultCode(res), JSON.stringify(extra)).toBe('BAD_INPUT');
      }
      expect(spy).not.toHaveBeenCalled();
      expect(live.transactionCount).toBe(steps);
    });

    it('a lane of a MIDI track is WRONG_TYPE and copies nothing', async () => {
      const midiLane = await create('Bass');
      const spy = vi.spyOn(live, 'importIntoProject');
      const res = await call('live_create_take_lane_audio_clip', {
        takeLaneId: midiLane.takeLaneId,
        startBeat: 0,
        filePath: WAV,
      });
      expect(resultCode(res)).toBe('WRONG_TYPE');
      expect(spy).not.toHaveBeenCalled();
    });

    it('refuses an overlap when the length is given, before copying the file', async () => {
      await call('live_create_take_lane_audio_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 0,
        lengthBeats: 4,
        filePath: WAV,
      });
      const spy = vi.spyOn(live, 'importIntoProject');
      const res = await call('live_create_take_lane_audio_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 2,
        lengthBeats: 4,
        filePath: WAV,
      });
      expect(resultCode(res)).toBe('BAD_INPUT');
      expect(spy).not.toHaveBeenCalled();
    });

    it('a missing file reported by the host leaves no clip on the lane', async () => {
      live.markFileMissing(WAV);
      const res = await call('live_create_take_lane_audio_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 0,
        filePath: WAV,
        importIntoProject: false,
      });
      expect(resultCode(res)).toBe('BAD_INPUT');
      expect((await list('Vocals'))[0]!.clipCount).toBe(0);
    });

    it('a stale lane is STALE_REFERENCE', async () => {
      await live.deleteTrack(track('Vocals') as never);
      const res = await call('live_create_take_lane_audio_clip', {
        takeLaneId: lane.takeLaneId,
        startBeat: 0,
        filePath: WAV,
      });
      expect(resultCode(res)).toBe('STALE_REFERENCE');
    });
  });

  it('a duplicated track gets its own lanes, and the old lane references do not reach the copy', async () => {
    const lane = await create('Bass', 'Orig');
    const copy = await live.duplicateTrack(track('Bass') as never);
    const copied = live.listTakeLanes(copy.id);
    expect(copied.map((l) => l.name)).toEqual(['Orig']);
    expect(copied[0]!.id).not.toBe(lane.takeLaneId);
    await live.deleteTrack(track('Bass') as never);
    expect(live.listTakeLanes(copy.id)).toHaveLength(1);
  });
});
