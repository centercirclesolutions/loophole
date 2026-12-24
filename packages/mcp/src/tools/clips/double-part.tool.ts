/** `live_double_part` (write): copy MIDI clips to a new track, whole octaves away. */

import { z } from 'zod';

import { runDoublePart } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { noteRewriteText } from '../../result/note-rewrites.js';
import { ok } from '../../result/ok.js';
import { ClipList, resolveClips, selectionText, UseSelection } from './targets.js';

const inputSchema = z
  .object({
    clipIds: ClipList,
    useSelection: UseSelection,
    octaves: z
      .number()
      .int()
      .min(-4)
      .max(4)
      .refine((value) => value !== 0, 'octaves cannot be 0')
      .optional()
      .describe('Octaves to move the copy, -4 to 4 and not 0 (default -1, one octave down)'),
    trackName: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Name of the new track (default: the source track name with "-1 oct" or similar)'),
  })
  .strict();

export const doublePartTool = defineTool({
  name: 'live_double_part',
  title: 'Double a part',
  description:
    'Double MIDI clips of one track on a new track, one or more octaves away (default one down). Name the ' +
    'clips with clipIds, or pass useSelection for the last "Send to Loophole" selection. The track is ' +
    'duplicated, so the new one has the same instrument, effects, levels and clip loops, right after the ' +
    'original; every other clip on the copy is then deleted and the notes of the chosen clips are moved. ' +
    'The original track and its clips are not changed. Take lanes of the original may be on the copy too ' +
    '(not verified). Notes that would leave MIDI range 0 to 127 are left out and counted in outOfRangeNotes. ' +
    'Refused before any write: clips on more than one track, a stale or audio clip, a take lane clip, or a ' +
    'track with a Drum Rack, where an octave shift plays other pads. If a later step fails, the new track is ' +
    'deleted again. Several undo steps: the duplicate, one per extra clip deleted, and the notes with the ' +
    'track name (not verified in Live). Both tracks sound together, so check levels afterwards. Returns ' +
    'the new trackId and trackName and each clip with its sourceClipId.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Each call adds another track.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const { clipIds, selection } = await resolveClips(bridge, args);
    const octaves = args.octaves ?? -1;
    const result = await runDoublePart(bridge, {
      clipIds,
      octaves,
      ...(args.trackName === undefined ? {} : { trackName: args.trackName }),
    });
    const skipped =
      result.outOfRangeNotes === 0
        ? ''
        : ` ${String(result.outOfRangeNotes)} note(s) fell outside MIDI range and were left out.`;
    return ok(
      { ...result, octaves, ...selection },
      `Doubled ${String(result.clips.length)} clip(s)${selectionText(selection)} on the new track ` +
        `"${result.trackName}", ${String(octaves)} octave(s).${skipped}${noteRewriteText(result)}`,
    );
  },
});
