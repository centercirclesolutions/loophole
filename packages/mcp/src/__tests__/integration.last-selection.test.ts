/** live_get_last_selection over the MCP wire, against the fake bridge. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import { assertNoForbiddenShapes, callTool, connect, type Connected } from './harness.js';

interface Selection {
  sent: boolean;
  message?: string;
  kind?: string;
  menuScope?: string;
  sequence?: number;
  sentAt?: string;
  ageSeconds?: number;
  stale?: boolean;
  staleReasons?: string[];
  arrangement?: {
    startBeat: number;
    endBeat: number;
    lengthBeats: number;
    tracks: { trackId: string; name: string | null; kind: string | null; stale: boolean }[];
  };
  clipSlots?: { slots: { slotId: string; track: string | null; stale: boolean }[] };
  track?: { name: string | null };
}

describe('live_get_last_selection over MCP', () => {
  let live: FakeLiveBridge;
  let conn: Connected;

  beforeEach(async () => {
    live = FakeLiveBridge.seeded();
    conn = await connect(live);
  });
  afterEach(async () => {
    await conn.close();
  });

  const call = async (): Promise<{ data: Selection; isError: boolean }> => {
    const res = await callTool(conn.client, 'live_get_last_selection', {});
    assertNoForbiddenShapes(res);
    return { data: res.structuredContent as unknown as Selection, isError: res.isError === true };
  };

  it('is a clear empty result, not an error, when nothing was sent', async () => {
    const { data, isError } = await call();
    expect(isError).toBe(false);
    expect(data.sent).toBe(false);
    expect(data.message).toContain('right-click');
    expect(data.message).toContain('Send to Loophole');
  });

  it('returns an Arrangement selection with resolved names, sequence and age, and no undo step', async () => {
    const tracks = live.getSongOverview().tracks;
    const vocals = tracks.find((t) => t.name === 'Vocals')!.id;
    const steps = live.transactionCount;
    live.recordSelection({
      kind: 'arrangement',
      menuScope: 'AudioTrack.ArrangementSelection',
      startBeat: 4,
      endBeat: 12,
      lanes: [{ trackId: vocals }],
      unmappedLanes: 0,
    });
    const { data, isError } = await call();
    expect(isError).toBe(false);
    expect(data).toMatchObject({
      sent: true,
      kind: 'arrangement',
      menuScope: 'AudioTrack.ArrangementSelection',
      sequence: 1,
      stale: false,
      staleReasons: [],
    });
    expect(data.ageSeconds).toBeGreaterThanOrEqual(0);
    expect(data.arrangement).toMatchObject({ startBeat: 4, endBeat: 12, lengthBeats: 8 });
    expect(data.arrangement?.tracks[0]).toMatchObject({ trackId: vocals, name: 'Vocals' });
    expect(live.transactionCount).toBe(steps);
  });

  it('increments the sequence on every send and reports only the newest', async () => {
    const tracks = live.getSongOverview().tracks;
    live.recordSelection({ kind: 'track', menuScope: 'AudioTrack', trackId: tracks[0]!.id });
    live.recordSelection({ kind: 'track', menuScope: 'MidiTrack', trackId: tracks[1]!.id });
    const { data } = await call();
    expect(data.sequence).toBe(2);
    expect(data.track?.name).toBe(tracks[1]!.name);
  });

  it('flags a deleted track as stale with a reason', async () => {
    const tracks = live.getSongOverview().tracks;
    const bass = tracks.find((t) => t.name === 'Bass')!.id;
    live.recordSelection({ kind: 'track', menuScope: 'MidiTrack', trackId: bass });
    await live.deleteTrack(bass);
    const { data, isError } = await call();
    expect(isError).toBe(false);
    expect(data.stale).toBe(true);
    expect(data.staleReasons?.[0]).toContain('no longer exists');
    expect(data.track?.name).toBeNull();
  });
});
