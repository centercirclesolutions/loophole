/**
 * The summary sentence a notes-writing tool adds when core's `confirmNoteWrites` had to
 * write a clip again because Live kept its old notes.
 */

import type { NoteRewrite } from '@othmanadi/loophole-core';

/** The rewrite fields a core handler result carries (see core's `noteRewriteFields`). */
export interface NoteRewriteFields {
  readonly noteRewrites?: readonly NoteRewrite[];
  readonly extraUndoSteps?: number;
}

/** Just the rewrite fields of a handler result, or `{}` when no clip was written again. */
export function noteRewriteFieldsOf(result: NoteRewriteFields): NoteRewriteFields {
  return result.noteRewrites === undefined || result.noteRewrites.length === 0
    ? {}
    : { noteRewrites: result.noteRewrites, extraUndoSteps: result.extraUndoSteps ?? 0 };
}

/** `''` when every write landed, else a sentence (with a leading space) naming the cost. */
export function noteRewriteText(fields: NoteRewriteFields): string {
  const clips = fields.noteRewrites?.length ?? 0;
  if (clips === 0) return '';
  return (
    ` Live kept the old notes in ${String(clips)} clip(s) on the first write; they were ` +
    `written again, which added ${String(fields.extraUndoSteps ?? 0)} undo step(s).`
  );
}
