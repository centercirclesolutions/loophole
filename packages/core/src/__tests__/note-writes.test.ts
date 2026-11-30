/**
 * The read-back check for note writes: `sameNotes` compares as Live reads notes back, and
 * `confirmNoteWrites` and the handlers that use it write a clip again when the fake drops
 * a write the way Live 12.4.25b2 does (the call resolves, the clip keeps its old notes).
 */

import { describe, expect, it } from 'vitest';

import { isPlayableClip, type NoteDTO, type Section } from '../dtos.js';
import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import { runBatch } from '../handlers/batch.js';
import { runHumanize } from '../handlers/humanize.js';
import {
  MAX_NOTE_REWRITES,
  confirmNoteWrites,
  noteRewriteFields,
  sameNotes,
} from '../handlers/note-writes.js';
import { runScaleLock } from '../handlers/scale-lock.js';
import { runSessionToSong } from '../handlers/session-to-song.js';
import type { ClipId } from '../ids.js';

const OLD: readonly NoteDTO[] = [
  { pitch: 60, startTime: 0, duration: 1, velocity: 100 },
  { pitch: 64, startTime: 1, duration: 1, velocity: 90 },
  { pitch: 67, startTime: 2, duration: 1, velocity: 80 },
];
const NEW: readonly NoteDTO[] = [{ pitch: 72, startTime: 0.5, duration: 0.25, velocity: 110 }];

/** Two MIDI clips on the seeded Set, for multi-clip writes. */
function twoClips(): { bridge: FakeLiveBridge; first: ClipId; second: ClipId } {
  const bridge = FakeLiveBridge.seeded();
  const clips = bridge
    .listTracks()
    .flatMap((track) => bridge.listClips(track.id).filter(isPlayableClip))
    .filter((clip) => clip.isMidi);
  return { bridge, first: clips[0]!.id, second: clips[1]!.id };
}

describe('sameNotes', () => {
  it('ignores order and fills in what Live reads back for an absent field', () => {
    const written: NoteDTO[] = [
      { pitch: 64, startTime: 1, duration: 1 },
      { pitch: 60, startTime: 0, duration: 1, velocity: 90, releaseVelocity: 20, selected: true },
    ];
    const readBack: NoteDTO[] = [
      {
        pitch: 60,
        startTime: 0,
        duration: 1,
        velocity: 90,
        muted: false,
        probability: 1,
        velocityDeviation: 0,
      },
      {
        pitch: 64,
        startTime: 1,
        duration: 1,
        velocity: 100,
        muted: false,
        probability: 1,
        velocityDeviation: 0,
      },
    ];
    expect(sameNotes(readBack, written)).toBe(true);
  });

  it('keeps duplicate and overlapping notes apart, as Live does', () => {
    const twice: NoteDTO[] = [
      { pitch: 60, startTime: 0, duration: 1, velocity: 100 },
      { pitch: 60, startTime: 0, duration: 1, velocity: 100 },
    ];
    expect(sameNotes(twice, twice)).toBe(true);
    expect(sameNotes(twice.slice(0, 1), twice)).toBe(false);
  });

  it('tells apart notes that differ in any compared field', () => {
    const base: NoteDTO = { pitch: 60, startTime: 0, duration: 1, velocity: 100 };
    for (const changed of [
      { pitch: 61 },
      { startTime: 0.001 },
      { duration: 1.5 },
      { velocity: 99.5 },
      { muted: true },
      { probability: 0.5 },
      { velocityDeviation: 3 },
    ]) {
      expect(sameNotes([{ ...base, ...changed }], [base])).toBe(false);
    }
    expect(sameNotes([{ ...base, startTime: 1e-9 }], [base])).toBe(true);
    expect(sameNotes([], [])).toBe(true);
  });
});

describe('confirmNoteWrites', () => {
  it('adds nothing when every write landed', async () => {
    const bridge = FakeLiveBridge.withOneMidiClip(OLD);
    const clipId = bridge.firstClipId;
    await bridge.setNotes(clipId, NEW);
    const steps = bridge.transactionCount;
    const check = await confirmNoteWrites(bridge, [{ clipId, notes: NEW }]);
    expect(check).toEqual({ rewritten: [], extraUndoSteps: 0 });
    expect(noteRewriteFields(check)).toEqual({});
    expect(bridge.transactionCount).toBe(steps);
  });

  it('writes a dropped clip again, one undo step per rewrite', async () => {
    const bridge = FakeLiveBridge.withOneMidiClip(OLD);
    const clipId = bridge.firstClipId;
    bridge.dropNoteWrites(1);
    const written = await bridge.setNotes(clipId, NEW);
    // The dropped write looks like a success that kept the old count.
    expect(written.count).toBe(OLD.length);
    expect(bridge.getNotes(clipId)).toEqual(OLD);
    const steps = bridge.transactionCount;
    const check = await confirmNoteWrites(bridge, [{ clipId, notes: NEW }]);
    expect(check).toEqual({ rewritten: [{ clipId, extraWrites: 1 }], extraUndoSteps: 1 });
    expect(noteRewriteFields(check)).toEqual({
      noteRewrites: [{ clipId, extraWrites: 1 }],
      extraUndoSteps: 1,
    });
    expect(sameNotes(bridge.getNotes(clipId), NEW)).toBe(true);
    expect(bridge.transactionCount).toBe(steps + 1);
  });

  it('fails naming the clip when the rewrites do not land either', async () => {
    const bridge = FakeLiveBridge.withOneMidiClip(OLD);
    const clipId = bridge.firstClipId;
    bridge.dropNoteWrites(1 + MAX_NOTE_REWRITES);
    await bridge.setNotes(clipId, NEW);
    const steps = bridge.transactionCount;
    const failure = await confirmNoteWrites(bridge, [{ clipId, notes: NEW }]).catch(
      (error: unknown) => error,
    );
    expect(isBridgeErrorOfCode(failure, 'SDK_REJECTED')).toBe(true);
    const message = (failure as Error).message;
    expect(message).toContain(clipId);
    expect(message).toContain(`holds ${String(OLD.length)}, ${String(NEW.length)} written`);
    expect(message).toContain(`${String(MAX_NOTE_REWRITES)} undo step(s)`);
    expect(bridge.droppedNoteWrites).toBe(1 + MAX_NOTE_REWRITES);
    expect(bridge.transactionCount).toBe(steps + MAX_NOTE_REWRITES);
    expect(bridge.getNotes(clipId)).toEqual(OLD);
  });

  it('checks the later write when one clip is written twice', async () => {
    const bridge = FakeLiveBridge.withOneMidiClip(OLD);
    const clipId = bridge.firstClipId;
    await bridge.setNotes(clipId, NEW);
    const check = await confirmNoteWrites(bridge, [
      { clipId, notes: OLD },
      { clipId, notes: NEW },
    ]);
    expect(check.rewritten).toEqual([]);
  });

  it('rewrites only the clip that was dropped', async () => {
    const { bridge, first, second } = twoClips();
    bridge.dropNoteWrites(1, [second]);
    await bridge.transaction(() =>
      Promise.all([bridge.setNotes(first, NEW), bridge.setNotes(second, NEW)]),
    );
    const check = await confirmNoteWrites(bridge, [
      { clipId: first, notes: NEW },
      { clipId: second, notes: NEW },
    ]);
    expect(check.rewritten).toEqual([{ clipId: second, extraWrites: 1 }]);
    expect(sameNotes(bridge.getNotes(first), NEW)).toBe(true);
    expect(sameNotes(bridge.getNotes(second), NEW)).toBe(true);
  });
});

describe('handlers that write notes check them afterwards', () => {
  it('runHumanize writes a dropped clip again and reports it', async () => {
    const { bridge, first, second } = twoClips();
    bridge.dropNoteWrites(1, [second]);
    const steps = bridge.transactionCount;
    const result = await runHumanize(
      bridge,
      {
        clipIds: [first, second],
        opts: { strength: 0.5, doTiming: true, doVelocity: true, doDuration: false },
      },
      () => 0.9,
    );
    expect(result).toEqual({
      clipCount: 2,
      noteRewrites: [{ clipId: second, extraWrites: 1 }],
      extraUndoSteps: 1,
    });
    expect(bridge.droppedNoteWrites).toBe(1);
    // The transaction plus the one rewrite.
    expect(bridge.transactionCount).toBe(steps + 2);
  });

  it('runHumanize keeps its usual result when nothing was dropped', async () => {
    const bridge = FakeLiveBridge.withOneMidiClip(OLD);
    const result = await runHumanize(
      bridge,
      {
        clipIds: [bridge.firstClipId],
        opts: { strength: 0.5, doTiming: true, doVelocity: true, doDuration: false },
      },
      () => 0.9,
    );
    expect(result).toEqual({ clipCount: 1 });
  });

  it('runScaleLock writes a dropped clip again and the notes end in scale', async () => {
    const offScale: NoteDTO[] = [{ pitch: 61, startTime: 0, duration: 1, velocity: 100 }];
    const bridge = FakeLiveBridge.withOneMidiClip(offScale);
    const clipId = bridge.firstClipId;
    bridge.dropNoteWrites(1);
    const result = await runScaleLock(bridge, { clipIds: [clipId], mode: 'up' });
    expect(result).toEqual({
      movedCount: 1,
      noteRewrites: [{ clipId, extraWrites: 1 }],
      extraUndoSteps: 1,
    });
    expect(bridge.getNotes(clipId).map((note) => note.pitch)).toEqual([62]);
  });

  it('runBatch writes a dropped set_notes clip again, with the rest of the batch in place', async () => {
    const stepsOf = async (drop: boolean) => {
      const bridge = FakeLiveBridge.withOneMidiClip(OLD);
      const clipId = bridge.firstClipId;
      if (drop) bridge.dropNoteWrites(1);
      const before = bridge.transactionCount;
      const result = await runBatch(bridge, [
        { op: 'set_tempo', bpm: 97 },
        { op: 'set_notes', clipId, notes: NEW },
      ]);
      return { bridge, clipId, result, steps: bridge.transactionCount - before };
    };
    const landed = await stepsOf(false);
    const { bridge, clipId, result, steps } = await stepsOf(true);
    expect(result.results[1]).toEqual({ op: 'set_notes', clipId, count: NEW.length });
    expect(result.noteRewrites).toEqual([{ clipId, extraWrites: 1 }]);
    expect(result.extraUndoSteps).toBe(1);
    expect(bridge.getSongOverview().tempo).toBe(97);
    expect(sameNotes(bridge.getNotes(clipId), NEW)).toBe(true);
    // The fake charges tempo its own step, as Live does; the rewrite adds one more.
    expect(steps).toBe(landed.steps + 1);
  });

  it('runBatch without set_notes reads no clip back', async () => {
    const bridge = FakeLiveBridge.withOneMidiClip(OLD);
    const result = await runBatch(bridge, [{ op: 'set_tempo', bpm: 97 }]);
    expect(result).toEqual({ applied: 1, results: [{ op: 'set_tempo', bpm: 97 }] });
  });

  it('runBatch fails when a set_notes clip never takes its notes', async () => {
    const bridge = FakeLiveBridge.withOneMidiClip(OLD);
    const clipId = bridge.firstClipId;
    bridge.dropNoteWrites(1 + MAX_NOTE_REWRITES);
    const failure = await runBatch(bridge, [
      { op: 'set_tempo', bpm: 97 },
      { op: 'set_notes', clipId, notes: NEW },
    ]).catch((error: unknown) => error);
    expect(isBridgeErrorOfCode(failure, 'SDK_REJECTED')).toBe(true);
    expect((failure as Error).message).toContain('Every other write of this call is in place');
    expect(bridge.getSongOverview().tempo).toBe(97);
  });

  it('runSessionToSong writes a dropped Arrangement clip again', async () => {
    const bridge = FakeLiveBridge.seededSession();
    const scenes = bridge.listScenes();
    const sectionMap: readonly Section[] = [{ name: 'Intro', sceneRef: scenes[0]!.id, bars: 1 }];
    bridge.dropNoteWrites(1);
    const result = await runSessionToSong(bridge, { sectionMap, timeSig: { num: 4, den: 4 } });
    expect(bridge.droppedNoteWrites).toBe(1);
    expect(result.noteRewrites).toHaveLength(1);
    expect(result.extraUndoSteps).toBe(1);
    const rewritten = result.noteRewrites![0]!.clipId;
    expect(bridge.getNotes(rewritten).length).toBeGreaterThan(0);
  });
});
