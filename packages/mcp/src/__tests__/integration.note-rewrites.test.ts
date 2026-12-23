/**
 * Dropped note writes over the MCP wire: when Live keeps a clip's old notes, the notes
 * tools write the clip again, say so in the result, and fail once the rewrites run out.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge, MAX_NOTE_REWRITES, type NoteDTO } from '@othmanadi/loophole-core';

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

const OLD: readonly NoteDTO[] = [
  { pitch: 60, startTime: 0, duration: 1, velocity: 100 },
  { pitch: 64, startTime: 1, duration: 1, velocity: 90 },
];
const NEW: readonly NoteDTO[] = [{ pitch: 72, startTime: 0.5, duration: 0.25, velocity: 110 }];

function textOf(res: { content?: unknown }): string {
  return (res.content as { text: string }[]).map((block) => block.text).join(' ');
}

describe('notes tools when Live drops a write', () => {
  it('live_set_notes writes the clip again and reports the extra undo step', async () => {
    const live = FakeLiveBridge.withOneMidiClip(OLD);
    conn = await connect(live);
    const clipId = live.firstClipId;
    live.dropNoteWrites(1);
    const steps = live.transactionCount;
    const res = await callTool(conn.client, 'live_set_notes', { clipId, notes: NEW });
    assertNoForbiddenShapes(res);
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({
      count: 1,
      noteRewrites: [{ clipId, extraWrites: 1 }],
      extraUndoSteps: 1,
    });
    expect(textOf(res)).toContain('Live kept the old notes in 1 clip(s)');
    expect(live.getNotes(clipId).map((note) => note.pitch)).toEqual([72]);
    expect(live.transactionCount).toBe(steps + 2);
  });

  it('live_set_notes keeps its usual result when the write lands', async () => {
    const live = FakeLiveBridge.withOneMidiClip(OLD);
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_set_notes', {
      clipId: live.firstClipId,
      notes: NEW,
    });
    expect(res.structuredContent).not.toHaveProperty('noteRewrites');
    expect(textOf(res)).not.toContain('old notes');
  });

  it('live_set_notes fails when the rewrites do not land either', async () => {
    const live = FakeLiveBridge.withOneMidiClip(OLD);
    conn = await connect(live);
    const clipId = live.firstClipId;
    live.dropNoteWrites(1 + MAX_NOTE_REWRITES);
    const res = await callTool(conn.client, 'live_set_notes', { clipId, notes: NEW });
    expect(res.isError).toBe(true);
    expect(resultCode(res)).toBe('SDK_REJECTED');
    expect(textOf(res)).toContain('Live did not apply the notes');
    expect(live.getNotes(clipId)).toEqual(OLD);
  });

  it('live_humanize and live_batch report the rewrite', async () => {
    const live = FakeLiveBridge.withOneMidiClip(OLD);
    conn = await connect(live);
    const clipId = live.firstClipId;
    live.dropNoteWrites(1);
    const humanized = await callTool(conn.client, 'live_humanize', {
      clipIds: [clipId],
      strength: 0.5,
      seed: 3,
    });
    expect(humanized.structuredContent).toMatchObject({
      written: true,
      noteRewrites: [{ clipId, extraWrites: 1 }],
      extraUndoSteps: 1,
    });
    live.dropNoteWrites(1);
    const batch = await callTool(conn.client, 'live_batch', {
      ops: [{ op: 'set_notes', clipId, notes: NEW }],
    });
    expect(batch.structuredContent).toMatchObject({
      applied: 1,
      results: [{ op: 'set_notes', clipId, count: 1 }],
      noteRewrites: [{ clipId, extraWrites: 1 }],
      extraUndoSteps: 1,
    });
    expect(textOf(batch)).toContain('Live kept the old notes in 1 clip(s)');
  });

  it('live_lock_to_scale reports the rewrite', async () => {
    const live = FakeLiveBridge.withOneMidiClip([
      { pitch: 61, startTime: 0, duration: 1, velocity: 100 },
    ]);
    conn = await connect(live);
    const clipId = live.firstClipId;
    live.dropNoteWrites(1);
    const res = await callTool(conn.client, 'live_lock_to_scale', { clipIds: [clipId] });
    expect(res.structuredContent).toMatchObject({
      movedCount: 1,
      written: true,
      noteRewrites: [{ clipId, extraWrites: 1 }],
    });
    expect(live.getNotes(clipId).map((note) => note.pitch)).toEqual([62]);
  });
});
