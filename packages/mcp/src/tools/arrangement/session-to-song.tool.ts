/**
 * `live_session_to_song` (write, destructive).
 *
 * The extension's "Build Arrangement from Session…" command as a tool, through core's
 * {@link runSessionToSong}. The plan is always computed first; existing Arrangement clips in
 * the way are only replaced when the caller says so.
 */

import { z } from 'zod';

import {
  type Section,
  type SessionToSongArgs,
  badInput,
  previewSessionToSong,
  runSessionToSong,
} from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { noteRewriteFieldsOf, noteRewriteText } from '../../result/note-rewrites.js';
import { ok } from '../../result/ok.js';
import { SceneReference } from '../../schemas/primitives.js';

/** A short loop under a long section can multiply into thousands of clips. */
const MAX_CLIPS = 1000;

const SectionInput = z
  .object({
    name: z.string().trim().min(1).max(200).describe('Section name, used for its cue point'),
    sceneId: SceneReference,
    bars: z.number().finite().gt(0).max(1000).describe('Length in bars of the time signature used'),
    color: z
      .number()
      .int()
      .min(0)
      .max(0xffffff)
      .optional()
      .describe("Color for the section's clips as 0xRRGGBB (default: each clip's own)"),
  })
  .strict();

const inputSchema = z
  .object({
    sections: z
      .array(SectionInput)
      .min(1)
      .max(64)
      .describe('The song in order from beat 0. A scene can be used more than once.'),
    timeSignature: z
      .object({
        numerator: z.number().int().min(1).max(99),
        denominator: z.union([
          z.literal(1),
          z.literal(2),
          z.literal(4),
          z.literal(8),
          z.literal(16),
        ]),
      })
      .strict()
      .optional()
      .describe('Used for scenes without a time signature of their own (default 4/4)'),
    replaceExisting: z
      .boolean()
      .optional()
      .describe(
        'Allow removing Arrangement clips and renaming cue points that are in the way (default false: refuse and change nothing)',
      ),
    dryRun: z.boolean().optional().describe('Only report the plan; write nothing (default false)'),
  })
  .strict();

export const sessionToSongTool = defineTool({
  name: 'live_session_to_song',
  title: 'Session to song',
  description:
    'Build an Arrangement from Session scenes, as the "Build Arrangement from Session…" scene menu command ' +
    'does. Sections are laid end to end from beat 0. In each, every clip of the scene is placed on its own ' +
    'track: a looping clip is repeated to fill the section and the last copy is cut to fit, a non-looping clip ' +
    'is placed once. Each section start gets a named cue point. Clips are new copies made from notes or the ' +
    'audio file, so clip envelopes, warp edits and other clip settings are not carried over; an audio clip ' +
    'with a custom loop or start is refused. Existing Arrangement clips from beat 0 to the end of the last ' +
    'placed clip are removed or cut, only on tracks that receive clips and only with replaceExisting true; ' +
    'otherwise the call is refused and lists them. A cue point already at a section start is renamed to the ' +
    'section, also only with replaceExisting true. Tempo and other cue points are left alone. A scene that has its own time signature uses it, and Live also reports one that was switched off, so check the ' +
    'signatures with dryRun. Everything is checked before the first write. Writes run in up to three ' +
    'transactions (clear, create, fill), so undoing takes several steps. Returns the sections with their start ' +
    'beats, the clip count and what was replaced.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const sectionMap: Section[] = args.sections.map(({ name, sceneId, bars, color }) => ({
      name,
      sceneRef: sceneId,
      bars,
      ...(color === undefined ? {} : { color }),
    }));
    const song: SessionToSongArgs = {
      sectionMap,
      timeSig: {
        num: args.timeSignature?.numerator ?? 4,
        den: args.timeSignature?.denominator ?? 4,
      },
    };
    const plan = previewSessionToSong(bridge, song);
    const data = {
      sections: plan.sections.map(({ name, startBeat, lengthBeats, timeSig }) => ({
        name,
        startBeat,
        lengthBeats,
        timeSignature: `${String(timeSig.num)}/${String(timeSig.den)}`,
      })),
      clipCount: plan.placementCount,
      cuePointCount: plan.cuePointCount,
      clearedToBeat: plan.clearedToBeat,
      overwrites: plan.overwrites,
      cuePointsInTheWay: plan.cuePointsInTheWay,
    };
    const old = plan.overwrites.reduce((sum, track) => sum + track.clipCount, 0);
    const shape = `${String(plan.sections.length)} section(s), ${String(plan.placementCount)} clip(s)`;
    if (args.dryRun === true) {
      return ok(
        { ...data, dryRun: true, written: false },
        `Would build ${shape} and replace ${String(old)} existing clip(s); nothing was written (dry run).`,
      );
    }
    if (plan.placementCount > MAX_CLIPS) {
      throw badInput(
        `This song needs ${String(plan.placementCount)} clips; the limit is ${String(MAX_CLIPS)}.`,
        'Use shorter sections, or lengthen the short loops first.',
      );
    }
    if (plan.overwrites.length > 0 && args.replaceExisting !== true) {
      const where = plan.overwrites
        .map((track) => `"${track.name}" (${String(track.clipCount)})`)
        .join(', ');
      throw badInput(
        `The Arrangement already has clips before beat ${String(plan.clearedToBeat)} on: ${where}. Nothing was changed.`,
        'Ask the user, then pass replaceExisting: true to replace them.',
      );
    }
    const names = new Map(plan.sections.map(({ startBeat, name }) => [startBeat, name]));
    const renamed = plan.cuePointsInTheWay.filter((cue) => names.get(cue.beat) !== cue.name);
    if (renamed.length > 0 && args.replaceExisting !== true) {
      const where = renamed.map((cue) => `"${cue.name}" at beat ${String(cue.beat)}`).join(', ');
      throw badInput(
        `The build would rename cue points already at section starts: ${where}. Nothing was changed.`,
        'Ask the user, then pass replaceExisting: true to rename them.',
      );
    }
    const result = await bridge.withProgress('Building arrangement…', async (progress) => {
      await progress.update('Placing clips and cue points…', 30);
      return runSessionToSong(bridge, song);
    });
    const rewrites = noteRewriteFieldsOf(result);
    return ok(
      {
        ...data,
        dryRun: false,
        written: result.undoStepCount > 0,
        transactionCount: result.undoStepCount,
        ...rewrites,
      },
      `Built ${shape}, replacing ${String(old)} existing clip(s).` + noteRewriteText(rewrites),
    );
  },
});
