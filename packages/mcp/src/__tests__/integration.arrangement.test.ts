/**
 * Arrangement tools over the MCP wire: create, clear range, delete clip. Each claim is
 * checked against real FakeLiveBridge state and its undo count.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClipReference, TrackReference } from '@othmanadi/loophole-core';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  type Connected,
} from './harness.js';

describe('Arrangement tools over MCP', () => {
  let live: FakeLiveBridge;
  let conn: Connected;
  let bass: TrackReference;
  let drums: TrackReference;
  let vocals: TrackReference;

  beforeEach(async () => {
    live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const tracks = live.getSongOverview().tracks;
    const byName = (name: string): TrackReference => {
      const found = tracks.find((t) => t.name === name);
      if (found === undefined) throw new Error(`no track ${name}`);
      return found.id;
    };
    bass = byName('Bass');
    drums = byName('Drums');
    vocals = byName('Vocals');
  });
  afterEach(async () => {
    await conn.close();
  });

  it('creates a clip at beat 8, fills it with notes, and round-trips them in two undo steps', async () => {
    const created = await callTool(conn.client, 'live_create_arrangement_midi_clip', {
      trackId: drums,
      startBeat: 8,
      lengthBeats: 4,
    });
    expect(created.isError).toBeFalsy();
    expect(created.structuredContent).toMatchObject({ trackId: drums, startBeat: 8, endBeat: 12 });
    const clipId = created.structuredContent?.clipId as ClipReference;
    expect(clipId).toMatch(/^lhref_clip_/);
    expect(live.transactionCount).toBe(1);
    assertNoForbiddenShapes(created);

    const notes = [
      { pitch: 36, startTime: 0, duration: 1 },
      { pitch: 38, startTime: 2, duration: 0.5 },
    ];
    const set = await callTool(conn.client, 'live_set_notes', { clipId, notes });
    expect(set.isError).toBeFalsy();
    const got = await callTool(conn.client, 'live_get_notes', { clipId });
    expect(got.structuredContent?.notes).toEqual(notes);
    // Create and set-notes are two calls, so two undo steps.
    expect(live.transactionCount).toBe(2);
  });

  it('refuses a clip overlapping an existing one, then accepts it after the range is cleared', async () => {
    const first = await callTool(conn.client, 'live_create_arrangement_midi_clip', {
      trackId: drums,
      startBeat: 8,
      lengthBeats: 4,
    });
    expect(first.isError).toBeFalsy();
    const before = live.transactionCount;
    const overlap = await callTool(conn.client, 'live_create_arrangement_midi_clip', {
      trackId: drums,
      startBeat: 10,
      lengthBeats: 4,
    });
    expect(resultCode(overlap)).toBe('BAD_INPUT');
    expect(JSON.stringify(overlap)).toContain('live_clear_arrangement_range');
    expect(live.transactionCount).toBe(before);
    // A clip that only touches is fine.
    const touching = await callTool(conn.client, 'live_create_arrangement_midi_clip', {
      trackId: drums,
      startBeat: 12,
      lengthBeats: 4,
    });
    expect(touching.isError).toBeFalsy();
  });

  it('lists the new clip as an Arrangement entry with length, muted and looping', async () => {
    await callTool(conn.client, 'live_create_arrangement_midi_clip', {
      trackId: drums,
      startBeat: 8,
      lengthBeats: 4,
    });
    const listed = await callTool(conn.client, 'live_list_clips', { trackId: drums });
    const arrangement = listed.structuredContent?.arrangement as Record<string, unknown>[];
    expect(arrangement).toHaveLength(1);
    expect(arrangement[0]).toMatchObject({
      startBeat: 8,
      endBeat: 12,
      lengthBeats: 4,
      muted: false,
      looping: false,
      kind: 'midi',
    });
  });

  it('rejects an audio track with WRONG_TYPE and commits nothing', async () => {
    const res = await callTool(conn.client, 'live_create_arrangement_midi_clip', {
      trackId: vocals,
      startBeat: 0,
      lengthBeats: 4,
    });
    expect(res.isError).toBe(true);
    expect(resultCode(res)).toBe('WRONG_TYPE');
    expect(live.transactionCount).toBe(0);
  });

  it('clear range removes a clip fully inside, reports the remaining count, and is destructive-hinted', async () => {
    await callTool(conn.client, 'live_create_arrangement_midi_clip', {
      trackId: bass,
      startBeat: 16,
      lengthBeats: 4,
    });
    const before = live.transactionCount;
    const res = await callTool(conn.client, 'live_clear_arrangement_range', {
      trackId: bass,
      startBeat: 12,
      endBeat: 24,
    });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({
      trackId: bass,
      startBeat: 12,
      endBeat: 24,
      remainingClips: 1, // the seeded 0..8 clip
    });
    expect(live.transactionCount).toBe(before + 1);
    assertNoForbiddenShapes(res);
    const { tools } = await conn.client.listTools();
    expect(tools.find((t) => t.name === 'live_clear_arrangement_range')?.annotations).toMatchObject(
      { destructiveHint: true, readOnlyHint: false },
    );
  });

  it('clear range with end at or before start fails schema validation with no write', async () => {
    const res = await callTool(conn.client, 'live_clear_arrangement_range', {
      trackId: bass,
      startBeat: 8,
      endBeat: 8,
    });
    expect(res.isError).toBe(true);
    expect(live.transactionCount).toBe(0);
  });

  it('delete clip on an Arrangement clip makes its reference stale', async () => {
    const arrangement = live.listClips(bass).find((c) => c.location === 'arrangement')!;
    const res = await callTool(conn.client, 'live_delete_clip', { clipId: arrangement.id });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toEqual({ deletedClipId: arrangement.id });
    expect(live.transactionCount).toBe(1);
    const again = await callTool(conn.client, 'live_get_notes', { clipId: arrangement.id });
    expect(again.isError).toBe(true);
    expect(resultCode(again)).toBe('STALE_REFERENCE');
    const second = await callTool(conn.client, 'live_delete_clip', { clipId: arrangement.id });
    expect(resultCode(second)).toBe('STALE_REFERENCE');
    expect(live.transactionCount).toBe(1);
  });

  it('delete clip on a Session clip reports its slot and leaves the slot empty', async () => {
    const session = live.listClips(bass).find((c) => c.location === 'session')!;
    const res = await callTool(conn.client, 'live_delete_clip', { clipId: session.id });
    expect(res.structuredContent).toEqual({ deletedClipId: session.id, slotId: session.slotId });
    const after = await callTool(conn.client, 'live_list_clips', { trackId: bass });
    const slots = after.structuredContent?.session as { slotId: string; kind: string }[];
    expect(slots.find((s) => s.slotId === session.slotId)?.kind).toBe('empty');
    assertNoForbiddenShapes(res);
  });
});
