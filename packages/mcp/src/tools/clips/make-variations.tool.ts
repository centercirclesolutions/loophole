/** `live_make_variations` (write): seeded variations of a MIDI clip in empty Session slots. */

import { z } from 'zod';

import {
  badInput,
  type ClipId,
  type ClipSlotId,
  MAX_VARIATIONS,
  runMakeVariations,
  selectedMidiClips,
  VARIATION_KINDS,
} from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { noteRewriteText } from '../../result/note-rewrites.js';
import { ok } from '../../result/ok.js';
import { ClipReference, ClipSlotReference } from '../../schemas/primitives.js';
import { MAX_SEED, seededRandom } from './humanize.tool.js';
import {
  assertOneSource,
  type SelectionFields,
  selectionFields,
  selectionText,
} from './targets.js';

const DEFAULT_AMOUNT = 0.35;

const inputSchema = z
  .object({
    clipId: ClipReference.optional().describe(
      'The MIDI clip to vary. Give this or useSelection, not both.',
    ),
    useSelection: z
      .boolean()
      .optional()
      .describe(
        'true: vary the one MIDI clip in the last "Send to Loophole" selection (default false). Empty ' +
          'slots selected with it are where the variations go.',
      ),
    slotIds: z
      .array(ClipSlotReference)
      .min(1)
      .max(MAX_VARIATIONS)
      .optional()
      .describe(
        'Empty slots on MIDI tracks to fill, in order. Omitted: the next empty slots below the clip.',
      ),
    count: z
      .number()
      .int()
      .min(1)
      .max(MAX_VARIATIONS)
      .optional()
      .describe(
        `How many variations, 1 to ${String(MAX_VARIATIONS)} (default: one per given or selected slot, else 1)`,
      ),
    amount: z
      .number()
      .finite()
      .min(0.05)
      .max(1)
      .optional()
      .describe('Share of the notes to change, 0.05 to 1 (default 0.35)'),
    kinds: z
      .array(z.enum(VARIATION_KINDS))
      .min(1)
      .optional()
      .describe(
        'Allowed changes: thin (remove a note), fill (repeat it a grid cell later), melody (move it one or ' +
          'two scale steps), rhythm (move it a grid cell), accents (louder or softer). Default all, without ' +
          'melody on a Drum Rack track.',
      ),
    seed: z
      .number()
      .int()
      .min(0)
      .max(MAX_SEED)
      .optional()
      .describe('Seed for the random draws; omitted: a random one, returned in the result'),
  })
  .strict();

export const makeVariationsTool = defineTool({
  name: 'live_make_variations',
  title: 'Make variations',
  description:
    'Make 1 to 8 variations of a MIDI clip in empty Session slots. The source clip is not changed and no ' +
    'clip is replaced. Name the clip with clipId, or pass useSelection for the last "Send to Loophole" ' +
    'selection, which must hold one MIDI clip; empty slots selected with it are filled, otherwise the next ' +
    "empty slots below the clip on its track. Each variation is what one pass of the clip's loop plays, with " +
    "about amount of its notes changed by one of kinds. Steps use the Set's grid (at most one beat) and " +
    "melody uses the Set's scale. Notes at the clip start stay in place. Each result differs from the source " +
    'and from the others. The clips take the source name with "var 1", "var 2" and its color. Not enough ' +
    'empty slots, or a stale reference, writes nothing. Clip envelopes are not copied. The clips are created ' +
    'in one transaction and filled in a second; the undo step count in Live is not verified. If filling ' +
    'fails, the new clips are deleted again. The same seed on the same notes, grid and scale repeats a ' +
    'result. Returns each new clip (clipId, slotId, sceneIndex, name, noteCount) and the seed.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Each call fills more slots.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    assertOneSource(args.clipId !== undefined, args.useSelection);
    let clipId: ClipId | undefined = args.clipId;
    let slotIds: readonly ClipSlotId[] | undefined = args.slotIds;
    let selection: SelectionFields = {};
    if (clipId === undefined) {
      const selected = await selectedMidiClips(bridge);
      if (selected.clipIds.length !== 1) {
        throw badInput(
          `The last selection holds ${String(selected.clipIds.length)} MIDI clips; select one to vary.`,
        );
      }
      clipId = selected.clipIds[0]!;
      if (slotIds === undefined && selected.emptySlotIds.length > 0) {
        slotIds = selected.emptySlotIds.slice(0, MAX_VARIATIONS);
      }
      selection = selectionFields(selected);
    }
    const seed = args.seed ?? Math.floor(Math.random() * (MAX_SEED + 1));
    const amount = args.amount ?? DEFAULT_AMOUNT;
    const result = await runMakeVariations(
      bridge,
      {
        clipId,
        amount,
        ...(slotIds === undefined ? {} : { slotIds }),
        ...(args.count === undefined ? {} : { count: args.count }),
        ...(args.kinds === undefined ? {} : { kinds: [...new Set(args.kinds)] }),
      },
      seededRandom(seed),
    );
    return ok(
      { sourceClipId: clipId, ...result, amount, seed, ...selection },
      `Made ${String(result.variations.length)} variation(s)${selectionText(selection)}: ` +
        `${result.variations.map((v) => `"${v.name}"`).join(', ')} (seed ${String(seed)}).` +
        noteRewriteText(result),
    );
  },
});
