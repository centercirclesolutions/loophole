/** live_get_set_report over the MCP wire. */

import { afterEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import { assertNoForbiddenShapes, callTool, connect, type Connected } from './harness.js';

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

interface Finding {
  count: number;
  shown: Record<string, unknown>[];
}
interface Report {
  song?: Record<string, unknown>;
  state?: Record<string, { count: number; shown: string[] }>;
  findings?: Record<string, Finding>;
  tracks: Record<string, unknown>[];
  totalTracks: number;
  nextOffset: number | null;
  _meta?: unknown;
}

async function open(live: FakeLiveBridge) {
  conn = await connect(live);
  const { client } = conn;
  return async (args: Record<string, unknown> = {}) => {
    const res = await callTool(client, 'live_get_set_report', args);
    assertNoForbiddenShapes(res);
    expect(JSON.stringify(res).length).toBeLessThan(25_000);
    const data = res.structuredContent as unknown as Report;
    expect(data._meta).toBeUndefined();
    return data;
  };
}

describe('live_get_set_report', () => {
  it('reports song, state, findings and compact track rows', async () => {
    const live = FakeLiveBridge.seeded();
    const [drums, bass, vocals] = live.listTracks();
    live.setTrackGroup(bass!.id, vocals!.id);
    await live.setTrackProps(drums!.id, { mute: true });
    await live.setTrackProps(bass!.id, { arm: true });
    const report = await (await open(live))();

    expect(report.song).toMatchObject({
      tempo: 124,
      grid: { quantization: '1/16', isTriplet: false },
      groupCount: 1,
      arrangementEndBeat: 8,
    });
    expect(report.state).toMatchObject({
      muted: { count: 1, shown: ['Drums'] },
      soloed: { count: 0, shown: [] },
      armed: { count: 1, shown: ['Bass'] },
    });
    expect(report.findings?.devicesShowingAlmostNoParameters).toMatchObject({
      count: 3,
      shown: [
        { name: 'Reverb', trackName: 'Drums', parameterCount: 1, inRack: true },
        { name: 'EQ Eight', trackName: 'Vocals', inRack: false },
        { name: 'Compressor' },
      ],
    });
    expect(report.nextOffset).toBeNull();
    expect(report.tracks).toHaveLength(report.totalTracks);
    expect(report.tracks[0]).toMatchObject({ name: 'Drums', mute: true, volumeDb: 0 });
    expect(report.tracks[1]).toMatchObject({ groupTrackName: 'Vocals', arrangementClips: 1 });
    // False flags and zero counts are left out.
    for (const key of ['mute', 'solo', 'takeLaneClips', 'role', 'isGroup']) {
      expect(report.tracks[1]).not.toHaveProperty(key);
    }
    expect(report.tracks.at(-1)).toMatchObject({ role: 'main' });
  });

  it('lists clean-up issues with ids live_clean_up_set accepts', async () => {
    const report = await (await open(FakeLiveBridge.seededMessySet()))();
    const { emptyTracks, placeholderNames, loopOverruns } = report.findings!;
    expect([emptyTracks!.count, placeholderNames!.count, loopOverruns!.count]).toEqual([1, 2, 1]);
    const res = await callTool(conn!.client, 'live_clean_up_set', {
      fixes: [{ issueId: emptyTracks!.shown[0]!.issueId }],
    });
    expect(res.structuredContent).toMatchObject({ deletedTrackCount: 1 });
  });

  it('pages a big Set under the size cap, with full counts and every track once', async () => {
    const live = FakeLiveBridge.seeded();
    for (let index = 0; index < 120; index += 1) {
      const track = await live.createTrack('midi');
      await live.setTrackProps(track.id, { mute: true, name: `Größe ${'ü'.repeat(60)} ${index}` });
    }
    const read = await open(live);
    const first = await read();
    expect(first.state?.muted?.count).toBe(120);
    expect(first.state?.muted?.shown).toHaveLength(8);
    expect(first.findings?.emptyTracks?.count).toBe(120);

    const seen = first.tracks.map((track) => track.trackId);
    let next = first.nextOffset;
    expect(next).not.toBeNull();
    while (next !== null) {
      const page = await read({ offset: next });
      expect(page).not.toHaveProperty('findings');
      expect(page.tracks.length).toBeGreaterThan(0);
      seen.push(...page.tracks.map((track) => track.trackId));
      next = page.nextOffset;
    }
    expect(seen).toEqual(live.listTrackDetails().map(({ id }) => id));
  });

  it('returns no tracks for an offset past the end', async () => {
    const report = await (await open(FakeLiveBridge.seeded()))({ offset: 999 });
    expect(report).toMatchObject({ tracks: [], nextOffset: null });
  });
});
