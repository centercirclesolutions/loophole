/** live_get_mixer and live_set_mixer over the MCP wire, including return and main tracks. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TrackReference } from '@othmanadi/loophole-core';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  type Connected,
} from './harness.js';

interface MixerEntry {
  trackId: string;
  name: string;
  role: string;
  volume: {
    paramId: string;
    value: number;
    min: number;
    max: number;
    defaultValue: number;
    volumeDb?: number | null;
  };
  panning: { paramId: string; value: number; min: number; max: number };
  sends: {
    index: number;
    paramId: string;
    value: number;
    returnTrackId: string | null;
    returnTrackName: string | null;
  }[];
}

describe('mixer tools over MCP', () => {
  let live: FakeLiveBridge;
  let conn: Connected;
  let bass: TrackReference;
  let reverb: TrackReference;
  let delay: TrackReference;
  let main: TrackReference;

  beforeEach(async () => {
    live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const overview = live.getSongOverview();
    bass = overview.tracks.find((t) => t.name === 'Bass')!.id;
    reverb = overview.returnTracks[0]!.id;
    delay = overview.returnTracks[1]!.id;
    main = overview.mainTrack.id;
  });
  afterEach(async () => {
    await conn.close();
  });

  it('live_get_song_overview lists the return tracks and the main track', async () => {
    const res = await callTool(conn.client, 'live_get_song_overview', {});
    const data = res.structuredContent as {
      returnTracks: { name: string; role: string }[];
      mainTrack: { name: string; role: string };
    };
    expect(data.returnTracks.map((t) => t.role)).toEqual(['return', 'return']);
    expect(data.mainTrack).toMatchObject({ name: 'Main', role: 'main' });
    assertNoForbiddenShapes(res);
  });

  it('live_get_mixer with no trackId returns regular, return and main tracks in order', async () => {
    const res = await callTool(conn.client, 'live_get_mixer', {});
    expect(res.isError).toBeFalsy();
    const tracks = (res.structuredContent as { tracks: MixerEntry[] }).tracks;
    expect(tracks.map((t) => [t.name, t.role])).toEqual([
      ['Drums', 'track'],
      ['Bass', 'track'],
      ['Vocals', 'track'],
      ['A-Reverb', 'return'],
      ['B-Delay', 'return'],
      ['Main', 'main'],
    ]);
    const bassEntry = tracks[1]!;
    expect(bassEntry.sends.map((s) => s.returnTrackName)).toEqual(['A-Reverb', 'B-Delay']);
    expect(bassEntry.sends[1]?.returnTrackId).toBe(delay);
    expect(bassEntry.panning).toMatchObject({ min: -1, max: 1 });
    expect(tracks[5]?.sends).toEqual([]);
    expect(live.transactionCount).toBe(0);
    assertNoForbiddenShapes(res);
  });

  it('live_get_mixer pages 60 regular tracks and always keeps the returns and the main track', async () => {
    for (let index = 0; index < 57; index += 1) await live.createTrack('midi');
    const seen: string[] = [];
    let offset = 0;
    let pages = 0;
    for (;;) {
      const res = await callTool(conn.client, 'live_get_mixer', { offset, limit: 100 });
      expect(res.isError).toBeFalsy();
      const data = res.structuredContent as unknown as {
        tracks: MixerEntry[];
        totalTracks: number;
        regularTotal: number;
        nextOffset: number | null;
        returned: number;
        _meta?: { loopholeResult?: { truncated?: unknown } };
      };
      pages += 1;
      // Never truncated by the size cap, never an empty or partial entry.
      expect(data._meta?.loopholeResult?.truncated).toBeFalsy();
      for (const entry of data.tracks) {
        expect(Object.keys(entry).sort()).toEqual(
          ['name', 'panning', 'role', 'sends', 'trackId', 'volume'].sort(),
        );
      }
      // Both returns and the main track are on every page, in order, after the regular ones.
      expect(data.tracks.slice(-3).map((t) => [t.name, t.role])).toEqual([
        ['A-Reverb', 'return'],
        ['B-Delay', 'return'],
        ['Main', 'main'],
      ]);
      expect(data.totalTracks).toBe(63);
      expect(data.regularTotal).toBe(60);
      expect(data.returned).toBe(data.tracks.length);
      const regular = data.tracks.filter((t) => t.role === 'track');
      expect(regular.length).toBeGreaterThan(0);
      seen.push(...regular.map((t) => t.trackId));
      const text = JSON.stringify(res.content);
      if (data.nextOffset === null) {
        expect(text).toContain('last page');
        break;
      }
      expect(text).toContain(`offset ${String(data.nextOffset)}`);
      expect(data.nextOffset).toBe(offset + regular.length);
      offset = data.nextOffset;
    }
    // limit 100 cannot fit the size budget, so the tool shrank the pages itself.
    expect(pages).toBeGreaterThan(1);
    expect(seen).toHaveLength(60);
    expect(new Set(seen).size).toBe(60);
    assertNoForbiddenShapes(await callTool(conn.client, 'live_get_mixer', { limit: 100 }));
  });

  it('live_get_mixer honours offset and limit and rejects out-of-range paging', async () => {
    const res = await callTool(conn.client, 'live_get_mixer', { offset: 1, limit: 1 });
    const data = res.structuredContent as unknown as {
      tracks: MixerEntry[];
      nextOffset: number | null;
    };
    expect(data.tracks.map((t) => t.name)).toEqual(['Bass', 'A-Reverb', 'B-Delay', 'Main']);
    expect(data.nextOffset).toBe(2);
    expect((await callTool(conn.client, 'live_get_mixer', { limit: 0 })).isError).toBe(true);
    expect((await callTool(conn.client, 'live_get_mixer', { offset: -1 })).isError).toBe(true);
  });

  it('live_get_mixer with a return track reference returns just that track', async () => {
    const res = await callTool(conn.client, 'live_get_mixer', { trackId: reverb });
    const tracks = (res.structuredContent as { tracks: MixerEntry[] }).tracks;
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ trackId: reverb, role: 'return', name: 'A-Reverb' });
  });

  it('live_set_mixer writes volume, pan and two sends and reads them back', async () => {
    const res = await callTool(conn.client, 'live_set_mixer', {
      trackId: bass,
      volume: 0.5,
      panning: 0.25,
      sends: [
        { index: 0, value: 0.1 },
        { index: 1, value: 0.9 },
      ],
    });
    expect(res.isError).toBeFalsy();
    const entry = res.structuredContent as unknown as MixerEntry;
    expect(entry.volume.value).toBe(0.5);
    expect(entry.panning.value).toBe(0.25);
    expect(entry.sends.map((s) => s.value)).toEqual([0.1, 0.9]);
    const reread = await live.getTrackMixer(bass);
    expect(reread.sends.map((s) => s.value)).toEqual([0.1, 0.9]);
    // Volume, pan and two sends in one call were ONE undo step (proven in Live 12.4.25).
    expect(live.transactionCount).toBe(1);
    assertNoForbiddenShapes(res);
  });

  it('live_get_mixer gives volumeDb on volume only, from the measured curve, null at value 0', async () => {
    await live.setMixer(bass, { volume: 0.5 });
    await live.setMixer(delay, { volume: 0 });
    const res = await callTool(conn.client, 'live_get_mixer', {});
    const tracks = (res.structuredContent as { tracks: MixerEntry[] }).tracks;
    const byName = new Map(tracks.map((t) => [t.name, t]));
    expect(byName.get('Bass')?.volume.volumeDb).toBe(-14);
    expect(byName.get('Drums')?.volume.volumeDb).toBe(0); // 0.85 is unity
    expect(byName.get('B-Delay')?.volume.volumeDb).toBeNull();
    expect(byName.get('Main')?.volume.volumeDb).toBe(0);
    // Panning and sends never get dB.
    const bassEntry = byName.get('Bass')!;
    expect(bassEntry.panning).not.toHaveProperty('volumeDb');
    for (const send of bassEntry.sends) expect(send).not.toHaveProperty('volumeDb');
  });

  it('live_set_mixer volumeDb writes the internal value and returns both', async () => {
    const res = await callTool(conn.client, 'live_set_mixer', { trackId: bass, volumeDb: -6 });
    expect(res.isError).toBeFalsy();
    const entry = res.structuredContent as unknown as MixerEntry;
    expect(entry.volume.value).toBeCloseTo(0.7, 12);
    expect(entry.volume.volumeDb).toBe(-6);
    expect((await live.getTrackMixer(bass)).volume.value).toBeCloseTo(0.7, 12);
    expect(live.transactionCount).toBe(1);
  });

  it('live_set_mixer volumeDb clamps: +12 dB to the top, -200 dB to 0 (null dB)', async () => {
    const top = await callTool(conn.client, 'live_set_mixer', { trackId: bass, volumeDb: 12 });
    expect((top.structuredContent as unknown as MixerEntry).volume).toMatchObject({
      value: 1,
      volumeDb: 6,
    });
    const low = await callTool(conn.client, 'live_set_mixer', { trackId: bass, volumeDb: -200 });
    expect((low.structuredContent as unknown as MixerEntry).volume).toMatchObject({
      value: 0,
      volumeDb: null,
    });
  });

  it('live_set_mixer volumeDb combines with panning in one write', async () => {
    const res = await callTool(conn.client, 'live_set_mixer', {
      trackId: bass,
      volumeDb: 0,
      panning: 0.25,
    });
    const entry = res.structuredContent as unknown as MixerEntry;
    expect(entry.volume.value).toBeCloseTo(0.85, 12);
    expect(entry.panning.value).toBe(0.25);
    expect(live.transactionCount).toBe(1);
  });

  it('live_set_mixer refuses volume and volumeDb together, writing nothing', async () => {
    const before = await live.getTrackMixer(bass);
    const res = await callTool(conn.client, 'live_set_mixer', {
      trackId: bass,
      volume: 0.5,
      volumeDb: -6,
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('volume or volumeDb, not both');
    expect(await live.getTrackMixer(bass)).toEqual(before);
    expect(live.transactionCount).toBe(0);
  });

  it('live_set_mixer works on a return track and on the main track', async () => {
    const ret = await callTool(conn.client, 'live_set_mixer', { trackId: delay, volume: 0.2 });
    expect(ret.structuredContent).toMatchObject({ role: 'return', name: 'B-Delay' });
    expect((await live.getTrackMixer(delay)).volume.value).toBe(0.2);
    const m = await callTool(conn.client, 'live_set_mixer', { trackId: main, panning: -0.5 });
    expect(m.structuredContent).toMatchObject({ role: 'main' });
    expect((await live.getTrackMixer(main)).panning.value).toBe(-0.5);
  });

  it('live_set_mixer with an out-of-range pan or a missing send changes nothing', async () => {
    const before = await live.getTrackMixer(bass);
    for (const args of [
      { trackId: bass, volume: 0.1, panning: 2 },
      { trackId: bass, volume: 0.1, sends: [{ index: 2, value: 0.5 }] },
    ]) {
      const res = await callTool(conn.client, 'live_set_mixer', args);
      expect(res.isError).toBe(true);
      expect(resultCode(res)).toBe('BAD_INPUT');
    }
    expect(await live.getTrackMixer(bass)).toEqual(before);
    expect(live.transactionCount).toBe(0);
  });

  it('live_set_param writes a return-track pan and a send level by their mixer references', async () => {
    const ret = (await live.getTrackMixer(reverb)).panning.id;
    const send = (await live.getTrackMixer(bass)).sends[0]!.id;
    const a = await callTool(conn.client, 'live_set_param', { paramId: ret, value: -0.75 });
    expect(a.isError).toBeFalsy();
    const b = await callTool(conn.client, 'live_set_param', { paramId: send, value: 0.4 });
    expect(b.isError).toBeFalsy();
    expect((await live.getTrackMixer(reverb)).panning.value).toBe(-0.75);
    expect((await live.getTrackMixer(bass)).sends[0]?.value).toBe(0.4);
  });

  it('live_insert_device and live_list_devices work on a return track', async () => {
    const ins = await callTool(conn.client, 'live_insert_device', {
      trackId: reverb,
      deviceName: 'Reverb',
      index: 0,
    });
    expect(ins.isError).toBeFalsy();
    const list = await callTool(conn.client, 'live_list_devices', { trackId: reverb });
    expect((list.structuredContent?.devices as { name: string }[]).map((d) => d.name)).toEqual([
      'Reverb',
    ]);
  });

  it('tools that need a regular track reject a return reference with WRONG_TYPE', async () => {
    const list = await callTool(conn.client, 'live_list_clips', { trackId: reverb });
    expect(resultCode(list)).toBe('WRONG_TYPE');
    const create = await callTool(conn.client, 'live_create_arrangement_midi_clip', {
      trackId: reverb,
      startBeat: 0,
      lengthBeats: 4,
    });
    expect(resultCode(create)).toBe('WRONG_TYPE');
    const render = await callTool(conn.client, 'live_render_track', {
      trackId: reverb,
      startBeat: 0,
      endBeat: 4,
    });
    expect(resultCode(render)).toBe('WRONG_TYPE');
    const clear = await callTool(conn.client, 'live_clear_arrangement_range', {
      trackId: main,
      startBeat: 0,
      endBeat: 4,
    });
    expect(resultCode(clear)).toBe('WRONG_TYPE');
    expect(live.transactionCount).toBe(0);
  });

  it('live_set_track_props renames a return track, and the arm on it is refused', async () => {
    const ok = await callTool(conn.client, 'live_set_track_props', {
      trackId: reverb,
      props: { name: 'Hall' },
    });
    expect(ok.isError).toBeFalsy();
    expect(live.getSongOverview().returnTracks[0]?.name).toBe('Hall');
    const arm = await callTool(conn.client, 'live_set_track_props', {
      trackId: reverb,
      props: { arm: true },
    });
    expect(resultCode(arm)).toBe('SDK_REJECTED');
  });
});
