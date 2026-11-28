/** live_list_tracks over the MCP wire, against the fake bridge. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import { assertNoForbiddenShapes, callTool, connect, type Connected } from './harness.js';

interface Entry {
  trackId: string;
  name: string;
  kind: string;
  role: string;
  isGroup: boolean;
  mute: boolean | null;
  solo: boolean | null;
  mutedViaSolo: boolean | null;
  arm: boolean | null;
  groupTrackId: string | null;
  groupTrackName: string | null;
  deviceCount: number;
  volume: number;
  volumeDb?: number | null;
  panning: number;
}

interface Listing {
  tracks: Entry[];
  totalTracks: number;
  regularTotal: number;
  offset: number;
  returned: number;
  nextOffset: number | null;
}

describe('live_list_tracks over MCP', () => {
  let live: FakeLiveBridge;
  let conn: Connected;

  beforeEach(async () => {
    live = FakeLiveBridge.seeded();
    conn = await connect(live);
  });
  afterEach(async () => {
    await conn.close();
  });

  const list = async (args: Record<string, unknown> = {}): Promise<Listing> => {
    const res = await callTool(conn.client, 'live_list_tracks', args);
    assertNoForbiddenShapes(res);
    expect(res.isError).not.toBe(true);
    return res.structuredContent as unknown as Listing;
  };
  const idOf = (name: string): string =>
    live.getSongOverview().tracks.find((track) => track.name === name)!.id;

  it('lists regular tracks, then returns, then main, with the controls and the fader', async () => {
    const data = await list();
    expect(data.tracks.map((t) => `${t.role}:${t.name}`)).toEqual([
      'track:Drums',
      'track:Bass',
      'track:Vocals',
      'return:A-Reverb',
      'return:B-Delay',
      'main:Main',
    ]);
    expect(data).toMatchObject({ totalTracks: 6, regularTotal: 3, offset: 0, returned: 6 });
    expect(data.nextOffset).toBeNull();
    const drums = data.tracks[0]!;
    expect(drums).toMatchObject({
      kind: 'midi',
      isGroup: false,
      mute: false,
      solo: false,
      mutedViaSolo: false,
      arm: false,
      groupTrackId: null,
      groupTrackName: null,
      deviceCount: 1,
      volume: 0.85,
      volumeDb: 0,
      panning: 0.5,
    });
    expect(data.tracks[2]).toMatchObject({ kind: 'audio', deviceCount: 2 });
  });

  it('reports mute, solo, arm and muted-via-solo as they are set', async () => {
    await callTool(conn.client, 'live_set_track_props', {
      trackId: idOf('Bass'),
      props: { solo: true },
    });
    await callTool(conn.client, 'live_set_track_props', {
      trackId: idOf('Drums'),
      props: { mute: true, arm: true },
    });
    const data = await list();
    const byName = new Map(data.tracks.map((t) => [t.name, t]));
    expect(byName.get('Bass')).toMatchObject({ solo: true, mute: false, mutedViaSolo: false });
    expect(byName.get('Drums')).toMatchObject({ mute: true, arm: true, mutedViaSolo: false });
    expect(byName.get('Vocals')).toMatchObject({ solo: false, mutedViaSolo: true });
  });

  it('reports a null for a control Live does not have on a return or the main track', async () => {
    const data = await list();
    const returned = data.tracks.find((t) => t.role === 'return')!;
    expect(returned).toMatchObject({ mute: false, solo: false, arm: null });
    const main = data.tracks.find((t) => t.role === 'main')!;
    expect(main).toMatchObject({ mute: null, solo: null, mutedViaSolo: null, arm: null });
  });

  it('reports group membership and which track is the group', async () => {
    live.setTrackGroup(idOf('Bass'), idOf('Drums'));
    live.setTrackGroup(idOf('Vocals'), idOf('Drums'));
    const data = await list();
    const byName = new Map(data.tracks.map((t) => [t.name, t]));
    expect(byName.get('Drums')).toMatchObject({ isGroup: true, groupTrackId: null });
    expect(byName.get('Bass')).toMatchObject({
      isGroup: false,
      groupTrackId: idOf('Drums'),
      groupTrackName: 'Drums',
    });
    expect(byName.get('Vocals')?.groupTrackName).toBe('Drums');
    live.setTrackGroup(idOf('Bass'), null);
    expect((await list()).tracks.find((t) => t.name === 'Bass')?.groupTrackId).toBeNull();
  });

  it('rejects a track in itself as its own group', () => {
    expect(() => live.setTrackGroup(idOf('Bass'), idOf('Bass'))).toThrow(/own group/);
  });

  it('pages regular tracks and always includes return and main tracks', async () => {
    const first = await list({ limit: 2 });
    expect(first.tracks.map((t) => t.name)).toEqual([
      'Drums',
      'Bass',
      'A-Reverb',
      'B-Delay',
      'Main',
    ]);
    expect(first).toMatchObject({ offset: 0, nextOffset: 2, regularTotal: 3 });
    const second = await list({ offset: 2, limit: 2 });
    expect(second.tracks.map((t) => t.name)).toEqual(['Vocals', 'A-Reverb', 'B-Delay', 'Main']);
    expect(second.nextOffset).toBeNull();
  });

  it('returns only return and main tracks for an offset past the end, and is not an error', async () => {
    const data = await list({ offset: 99 });
    expect(data.tracks.map((t) => t.role)).toEqual(['return', 'return', 'main']);
    expect(data.offset).toBe(3);
  });

  it('a Set with no regular tracks still lists the main track', async () => {
    const empty = FakeLiveBridge.seeded();
    for (const track of empty.getSongOverview().tracks) await empty.deleteTrack(track.id);
    const other = await connect(empty);
    try {
      const res = await callTool(other.client, 'live_list_tracks', {});
      const data = res.structuredContent as unknown as Listing;
      expect(data.regularTotal).toBe(0);
      expect(data.tracks.map((t) => t.role)).toEqual(['return', 'return', 'main']);
    } finally {
      await other.close();
    }
  });

  it('does not write to the Set', async () => {
    const steps = live.transactionCount;
    await list();
    expect(live.transactionCount).toBe(steps);
  });

  it('references from the list address the tracks in other tools', async () => {
    const data = await list();
    const bass = data.tracks.find((t) => t.name === 'Bass')!;
    const res = await callTool(conn.client, 'live_get_mixer', { trackId: bass.trackId });
    expect(res.isError).not.toBe(true);
  });
});
