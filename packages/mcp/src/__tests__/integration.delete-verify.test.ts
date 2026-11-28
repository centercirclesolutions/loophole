/** live_delete_clip checks the clip is really gone after the call. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClipReference } from '@othmanadi/loophole-core';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import { callTool, connect, resultCode, type Connected } from './harness.js';

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

function clipOn(live: FakeLiveBridge, track: string, location: 'session' | 'arrangement') {
  const id = live.listTracks().find((t) => t.name === track)!.id;
  return live.listClips(id).find((c) => c.location === location && c.kind !== 'empty')!
    .id as ClipReference;
}

describe('live_delete_clip verification', () => {
  it('returns SDK_REJECTED when Live reports the delete and leaves the clip', async () => {
    const live = FakeLiveBridge.seeded();
    vi.spyOn(live, 'deleteClip').mockResolvedValue(undefined);
    conn = await connect(live);
    const clipId = clipOn(live, 'Bass', 'arrangement');
    const res = await callTool(conn.client, 'live_delete_clip', { clipId });
    expect(resultCode(res)).toBe('SDK_REJECTED');
    expect(JSON.stringify(res.content)).toContain('still in the Set');
    expect(live.getClip(clipId).name).toBe('Bass (arr)');
  });

  it('still reports a real Arrangement and Session delete as done', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const arr = await callTool(conn.client, 'live_delete_clip', {
      clipId: clipOn(live, 'Bass', 'arrangement'),
    });
    expect(arr.isError).not.toBe(true);
    const ses = await callTool(conn.client, 'live_delete_clip', {
      clipId: clipOn(live, 'Bass', 'session'),
    });
    expect(ses.structuredContent).toHaveProperty('slotId');
  });

  it('a delete that fails for another reason keeps its own error', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const clipId = clipOn(live, 'Bass', 'arrangement');
    await live.deleteClip(clipId);
    const res = await callTool(conn.client, 'live_delete_clip', { clipId });
    expect(resultCode(res)).toBe('STALE_REFERENCE');
  });
});
