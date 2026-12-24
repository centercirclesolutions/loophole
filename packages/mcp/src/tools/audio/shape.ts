/** Shared input schemas and result shaping for the audio tools. */

import { z } from 'zod';

import type { ClipInfo, ImportOutcome } from '@othmanadi/loophole-core';

export const FilePath = z
  .string()
  .min(1)
  .max(1024)
  .describe(
    'Absolute path of an audio file on the machine running Live, for example C:\\Samples\\kick.wav. ' +
      'Allowed extensions: .wav .aif .aiff .flac .mp3 .ogg .m4a. Network paths and ".." are refused.',
  );

export const ImportFlag = z
  .boolean()
  .optional()
  .describe(
    'Omitted: copy the file into the Live project folder first and use the copy; if Live refuses the copy, use ' +
      "the file where it is and say why in notImported (Live 12.4.25 refuses files outside Ableton's extension " +
      'folders). true: fail when Live refuses the copy. false: use the file where it is. Whether undo removes ' +
      'the copy is not verified.',
  );

export const IsWarped = z
  .boolean()
  .optional()
  .describe(
    "Whether the clip is warped. Omitted: Live uses the file's saved settings or its Auto-Warp preference. Required when loopSettings is given.",
  );

export const LoopSettings = z
  .object({
    looping: z.boolean(),
    startMarker: z.number().finite().describe('Clip start, in beats'),
    endMarker: z.number().finite().describe('Clip end, in beats; at least startMarker'),
    loopStart: z.number().finite().describe('Loop start, in beats'),
    loopEnd: z.number().finite().describe('Loop end, in beats; the loop is at least 0.25 beats'),
  })
  .strict()
  .optional()
  .describe(
    'Initial loop settings in beats (needs isWarped). With looping false, loopStart and loopEnd must equal ' +
      'startMarker and endMarker. An unwarped clip cannot loop and needs non-negative positions.',
  );

/** The settable warp modes; a test pins this list to core's `SETTABLE_WARP_MODES`. */
export const WarpModeEnum = z.enum([
  'beats',
  'tones',
  'texture',
  'repitch',
  'complex',
  'complex-pro',
]);

/** The audio fields every creation result reports. */
export function audioFields(clip: ClipInfo): {
  readonly filePath: string | null;
  readonly warping: boolean | null;
  readonly warpMode: string | null;
} {
  return {
    filePath: 'filePath' in clip && clip.filePath !== undefined ? clip.filePath : null,
    warping: 'warping' in clip && clip.warping !== undefined ? clip.warping : null,
    warpMode: 'warpMode' in clip && clip.warpMode !== undefined ? clip.warpMode : null,
  };
}

type ImportReport = Pick<ImportOutcome, 'imported' | 'notImported'>;

export function importFields(report: ImportReport): {
  readonly importedFrom?: string;
  readonly notImported?: string;
} {
  return {
    ...(report.imported === undefined ? {} : { importedFrom: report.imported.sourcePath }),
    ...(report.notImported === undefined ? {} : { notImported: report.notImported }),
  };
}

/** What to add to a summary when Live refused the copy; empty otherwise. */
export function importNote(report: Pick<ImportReport, 'notImported'>): string {
  return report.notImported === undefined
    ? ''
    : ' Not copied into the project folder (see notImported): the Set uses the audio from where it is, ' +
        "and Live's Collect All and Save brings it into the project.";
}
