/** live_get_clip and live_set_clip_props over the MCP wire. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClipReference } from '@othmanadi/loophole-core';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  type Connected,
} from './harness.js';

describe('clip property tools over MCP', () => {
  let live: FakeLiveBridge;
  let conn: Connected;
  let bassSession: ClipReference;
  let voxArrangement: ClipReference;

  beforeEach(async () => {
    live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const find = (name: string, location: 'session' | 'arrangement'): ClipReference => {
      const track = live.listTracks().find((t) => t.name === name)!;
      return live.listClips(track.id).find((c) => c.location === location && c.kind !== 'empty')!
        .id as ClipReference;
    };
    bassSession = find('Bass', 'session');
    voxArrangement = find('Vocals', 'arrangement');
  });
  afterEach(async () => {
    await conn.close();
  });

  it('live_get_clip returns geometry, slot and scene for a Session clip, with no warp fields for MIDI', async () => {
    const res = await callTool(conn.client, 'live_get_clip', { clipId: bassSession });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({
      clipId: bassSession,
      location: 'session',
      kind: 'midi',
      name: 'Bassline',
      looping: true,
      startBeat: 0,
      endBeat: 4,
      lengthBeats: 4,
      loopStart: 0,
      loopEnd: 4,
      endMarker: 4,
      sceneIndex: 0,
    });
    expect(res.structuredContent?.slotId).toMatch(/^lhref_slot_/);
    expect('warping' in (res.structuredContent ?? {})).toBe(false);
    expect(live.transactionCount).toBe(0);
    assertNoForbiddenShapes(res);
  });

  it('live_get_clip reports warping, warpMode and warpMarkerCount for an audio clip', async () => {
    const res = await callTool(conn.client, 'live_get_clip', { clipId: voxArrangement });
    expect(res.structuredContent).toMatchObject({
      location: 'arrangement',
      kind: 'audio',
      warping: false,
      warpMode: 'beats',
      warpMarkerCount: 0,
    });
    expect('slotId' in (res.structuredContent ?? {})).toBe(false);
  });

  it('live_get_clip rejects a slot reference and a deleted clip', async () => {
    const track = live.listTracks().find((t) => t.name === 'Drums')!;
    const empty = live.listClips(track.id).find((c) => c.kind === 'empty')!;
    const wrong = await callTool(conn.client, 'live_get_clip', { clipId: empty.id });
    expect(wrong.isError).toBe(true);
    await live.deleteClip(bassSession);
    const stale = await callTool(conn.client, 'live_get_clip', { clipId: bassSession });
    expect(resultCode(stale)).toBe('STALE_REFERENCE');
  });

  it('live_set_clip_props writes name, mute and looping and reads them back', async () => {
    const res = await callTool(conn.client, 'live_set_clip_props', {
      clipId: bassSession,
      props: { name: 'Hook', muted: true, looping: false, color: 0x00ff00 },
    });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({
      clipId: bassSession,
      name: 'Hook',
      muted: true,
      looping: false,
      color: 0x00ff00,
      loopStart: 0,
      loopEnd: 4,
    });
    expect(live.getClip(bassSession)).toMatchObject({ name: 'Hook', muted: true, looping: false });
    // The fake groups a clip patch into one step; Live's grouping of several clip
    // properties is unverified (see the smoke checklist), so only a lower bound is claimed.
    expect(live.transactionCount).toBeGreaterThanOrEqual(1);
    assertNoForbiddenShapes(res);
  });

  it('live_set_clip_props on an unwarped audio clip reports warping true after looping on', async () => {
    const res = await callTool(conn.client, 'live_set_clip_props', {
      clipId: voxArrangement,
      props: { looping: true },
    });
    expect(res.structuredContent).toMatchObject({ looping: true, warping: true });
    expect(live.transactionCount).toBe(1);
  });

  it('live_set_clip_props rejects a color outside 0..0xFFFFFF before any write', async () => {
    const res = await callTool(conn.client, 'live_set_clip_props', {
      clipId: bassSession,
      props: { color: 0x1000000 },
    });
    expect(res.isError).toBe(true);
    expect(live.transactionCount).toBe(0);
    expect(live.getClip(bassSession).color).toBe(255);
  });
});
