/**
 * `live_lock_to_scale` (write).
 *
 * The extension's "Lock to Scale…" command as a tool: move every off-scale note of one or
 * more MIDI clips onto the Set's scale through core's {@link runScaleLock}, or with dryRun
 * only count them. The scale is the one the Set already has; this tool never picks a key.
 */

import { z } from 'zod';

import { type Scale, runScaleLock, snapToScale } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { noteRewriteFieldsOf, noteRewriteText } from '../../result/note-rewrites.js';
import { ok } from '../../result/ok.js';
import { ClipList, resolveClips, selectionText, UseSelection } from './targets.js';

const PITCH_CLASS_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const inputSchema = z
  .object({
    clipIds: ClipList,
    useSelection: UseSelection,
    mode: z
      .enum(['nearest', 'up', 'down'])
      .optional()
      .describe(
        'Where an off-scale note goes: the nearest scale note (default; a tie goes up), the next one up, or the next one down',
      ),
    dryRun: z
      .boolean()
      .optional()
      .describe('Only count the notes that would move; write nothing (default false)'),
  })
  .strict();

export const lockToScaleTool = defineTool({
  name: 'live_lock_to_scale',
  title: 'Lock to scale',
  description:
    'Move every off-scale note of one or more MIDI clips (clipIds, or the last selection with useSelection) onto the Set\'s scale, as the "Lock to Scale…" clip ' +
    'menu command does. The scale is the root and scale the Set already has (also when Scale Mode is off, ' +
    'reported as scaleMode); change it in Live first to lock to another key. Only pitches change. Every clip ' +
    'reference is read first, so a stale or non-MIDI clip changes nothing; when no note is off the scale, ' +
    'nothing is written. Otherwise all clips are written in one transaction, one undo step in Live 12.4.25. ' +
    'Each clip is read back afterwards: Live sometimes keeps the old notes without an error, and such a ' +
    'clip is written again by itself (one more undo step each, reported as noteRewrites and ' +
    'extraUndoSteps); if it still keeps them, the call fails. dryRun counts the notes that would move ' +
    'without writing. Returns movedCount, noteCount and the scale used.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // A second run finds every note in scale already and writes nothing.
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const overview = bridge.getSongOverview();
    const scale: Scale = { root: overview.rootNote, intervals: overview.scaleIntervals };
    const mode = args.mode ?? 'nearest';
    const { clipIds, selection } = await resolveClips(bridge, args);
    // Resolve every clip as a MIDI clip and count before anything is written.
    let noteCount = 0;
    let wouldMove = 0;
    for (const id of clipIds) {
      const notes = bridge.getNotes(id);
      noteCount += notes.length;
      wouldMove += snapToScale(notes, scale, mode).movedCount;
    }
    const root = PITCH_CLASS_NAMES[((overview.rootNote % 12) + 12) % 12] ?? '?';
    const scaleInfo = {
      rootNote: overview.rootNote,
      scaleName: overview.scaleName,
      label: overview.scaleName.length > 0 ? `${root} ${overview.scaleName}` : root,
      intervals: [...overview.scaleIntervals],
      scaleMode: overview.scaleMode,
    };
    const base = { clipCount: clipIds.length, noteCount, mode, scale: scaleInfo, ...selection };
    if (args.dryRun === true) {
      return ok(
        { ...base, dryRun: true, movedCount: wouldMove, written: false },
        `${String(wouldMove)} of ${String(noteCount)} note(s) are off ${scaleInfo.label}; nothing was written (dry run).`,
      );
    }
    if (wouldMove === 0) {
      return ok(
        { ...base, dryRun: false, movedCount: 0, written: false },
        `Every note is already in ${scaleInfo.label}; nothing was written.`,
      );
    }
    const result = await runScaleLock(bridge, { clipIds, mode });
    const rewrites = noteRewriteFieldsOf(result);
    return ok(
      { ...base, dryRun: false, movedCount: result.movedCount, written: true, ...rewrites },
      `Moved ${String(result.movedCount)} of ${String(noteCount)} note(s) onto ${scaleInfo.label}${selectionText(selection)}.` +
        noteRewriteText(rewrites),
    );
  },
});
