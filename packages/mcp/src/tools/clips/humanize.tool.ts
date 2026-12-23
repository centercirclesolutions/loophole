/**
 * `live_humanize` (write).
 *
 * The extension's "Humanize…" command as a tool: nudge timing, velocity and optionally
 * duration of every note in one or more MIDI clips, with optional swing, through core's
 * {@link runHumanize}. Every clip is written inside one transaction. The random draws come
 * from a seeded generator, so a run can be repeated exactly: the seed is returned.
 */

import { z } from 'zod';

import { type HumanizeOpts, runHumanize } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { noteRewriteFieldsOf, noteRewriteText } from '../../result/note-rewrites.js';
import { ok } from '../../result/ok.js';
import { ClipReference } from '../../schemas/primitives.js';

/** The Humanize dialog's defaults (extension webviews/humanize.html). */
const DEFAULT_STRENGTH = 0.35;
const MAX_SEED = 0xffff_ffff;

/** mulberry32: a small seeded PRNG with draws in [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ClipList = z
  .array(ClipReference)
  .min(1)
  .max(64)
  .refine((ids) => new Set(ids).size === ids.length, 'Give each clip reference once')
  .describe('The MIDI clips to change (Session or Arrangement), each once');

const inputSchema = z
  .object({
    clipIds: ClipList,
    strength: z
      .number()
      .finite()
      .min(0)
      .max(1)
      .optional()
      .describe(
        'Overall amount, 0 to 1 (default 0.35, as in the Humanize dialog). 0 changes nothing.',
      ),
    swing: z
      .number()
      .finite()
      .min(0)
      .max(1)
      .optional()
      .describe("Swing, 0 to 1 (default 0): delays notes on the off-beat cells of the Set's grid"),
    timing: z.boolean().optional().describe('Nudge note start times (default true)'),
    velocity: z
      .boolean()
      .optional()
      .describe('Vary velocities, kept within 1 to 127 (default true)'),
    duration: z.boolean().optional().describe('Vary note lengths (default false)'),
    living: z
      .boolean()
      .optional()
      .describe(
        'Also write note probability and velocity range for a less fixed pattern (default false)',
      ),
    seed: z
      .number()
      .int()
      .min(0)
      .max(MAX_SEED)
      .optional()
      .describe(
        'Seed for the random draws: the same seed on the same notes and grid gives the same result. ' +
          'Omitted: a random seed, returned in the result.',
      ),
  })
  .strict();

export const humanizeTool = defineTool({
  name: 'live_humanize',
  title: 'Humanize',
  description:
    'Humanize the notes of one or more MIDI clips, as the "Humanize…" clip menu command does. At strength s, ' +
    "start times move by up to s grid cells either way (the grid is the Set's grid setting; None counts as " +
    'one beat; no note moves before 0), velocities by up to 64·s (kept within 1 to 127) and, with duration, ' +
    'lengths by up to 50%·s. Swing w delays every note on an odd grid cell by w/2 of a cell. living also ' +
    'writes a probability between 1 and 1 - 0.3·s and a velocity range up to 16·s. Running it again moves ' +
    'the notes again from where they are. Every clip reference is read first, so a stale or ' +
    'non-MIDI clip changes nothing. All clips are then written in one transaction, one undo step in Live ' +
    '12.4.25. Each clip is read back afterwards: Live sometimes keeps the old notes without an error, and ' +
    'such a clip is written again by itself (one more undo step each, reported as noteRewrites and ' +
    'extraUndoSteps); if it still keeps them, the call fails. The draws are seeded: pass the returned seed ' +
    'again on the same notes to get the same result, or a new one for another variation. Returns ' +
    'clipCount, noteCount and the seed. Read the result with live_get_notes.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Each call moves the notes again (from where the last call left them).
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    // Resolve every clip as a MIDI clip before anything is written.
    const noteCount = args.clipIds.reduce((sum, id) => sum + bridge.getNotes(id).length, 0);
    const seed = args.seed ?? Math.floor(Math.random() * (MAX_SEED + 1));
    const opts: HumanizeOpts = {
      strength: args.strength ?? DEFAULT_STRENGTH,
      ...(args.swing === undefined ? {} : { swing: args.swing }),
      doTiming: args.timing ?? true,
      doVelocity: args.velocity ?? true,
      doDuration: args.duration ?? false,
      living: args.living ?? false,
    };
    // Strength 0 or no notes would change nothing; skip the write so no undo step is added.
    const written = opts.strength > 0 && noteCount > 0;
    const rewrites = written
      ? noteRewriteFieldsOf(
          await runHumanize(bridge, { clipIds: args.clipIds, opts }, seededRandom(seed)),
        )
      : {};
    const clipCount = args.clipIds.length;
    const data = {
      clipCount,
      noteCount,
      seed,
      written,
      strength: opts.strength,
      swing: opts.swing ?? 0,
      timing: opts.doTiming,
      velocity: opts.doVelocity,
      duration: opts.doDuration,
      living: opts.living ?? false,
      ...rewrites,
    };
    return ok(
      data,
      written
        ? `Humanized ${String(noteCount)} note(s) in ${String(clipCount)} clip(s) (seed ${String(seed)}).` +
            noteRewriteText(rewrites)
        : `Nothing to change (${opts.strength === 0 ? 'strength 0' : 'no notes'}); nothing was written.`,
    );
  },
});
