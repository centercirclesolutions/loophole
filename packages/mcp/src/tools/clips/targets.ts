/** Which clips a note tool acts on: references, or what the user last sent to Loophole. */

import { z } from 'zod';

import {
  badInput,
  type ClipId,
  type LiveBridge,
  type SelectedMidiClips,
  selectedMidiClips,
} from '@othmanadi/loophole-core';

import { ClipReference } from '../../schemas/primitives.js';

export const ClipList = z
  .array(ClipReference)
  .min(1)
  .max(64)
  .refine((ids) => new Set(ids).size === ids.length, 'Give each clip reference once')
  .optional()
  .describe(
    'The MIDI clips (Session or Arrangement), each once. Give this or useSelection, not both.',
  );

export const UseSelection = z
  .boolean()
  .optional()
  .describe(
    'true: use the MIDI clips of the last "Send to Loophole" selection instead of references ' +
      '(default false). An Arrangement selection means every clip that overlaps it, whole.',
  );

/** What the result says about the selection used; empty when references were given. */
export interface SelectionFields {
  readonly selection?: {
    readonly sequence: number;
    readonly ageSeconds: number;
    readonly skippedAudioClips: number;
  };
}

export function selectionFields(selected: SelectedMidiClips): SelectionFields {
  const { sequence, ageSeconds, skippedAudioClips } = selected;
  return { selection: { sequence, ageSeconds, skippedAudioClips } };
}

export function selectionText({ selection }: SelectionFields): string {
  return selection === undefined
    ? ''
    : ` from selection #${String(selection.sequence)} (sent ${String(selection.ageSeconds)} s ago)`;
}

/** Refuse a call that names its clips in no way, or in both ways. */
export function assertOneSource(hasReference: boolean, useSelection: boolean | undefined): void {
  if (hasReference === (useSelection === true)) {
    throw badInput('Give clip references or useSelection: true, and not both.');
  }
}

export async function resolveClips(
  bridge: LiveBridge,
  args: {
    readonly clipIds?: readonly ClipId[] | undefined;
    readonly useSelection?: boolean | undefined;
  },
): Promise<{ readonly clipIds: readonly ClipId[]; readonly selection: SelectionFields }> {
  assertOneSource(args.clipIds !== undefined, args.useSelection);
  if (args.clipIds !== undefined) return { clipIds: args.clipIds, selection: {} };
  const selected = await selectedMidiClips(bridge);
  return { clipIds: selected.clipIds, selection: selectionFields(selected) };
}
