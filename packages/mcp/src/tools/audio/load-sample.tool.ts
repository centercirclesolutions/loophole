/**
 * `live_load_sample` (write).
 *
 * Load an audio file into a Simpler: replace the sample of an existing one, or insert a
 * new Simpler on a track or in a rack chain and load the file into it.
 */

import { z } from 'zod';

import { runLoadSample } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ChainReference, DeviceReference, TrackReference } from '../../schemas/primitives.js';
import { FilePath, ImportFlag, importFields, importNote } from './shape.js';

const inputSchema = z
  .object({
    filePath: FilePath,
    importIntoProject: ImportFlag,
    deviceId: DeviceReference.optional().describe(
      'An existing Simpler (type "simpler" in live_list_devices): its sample is replaced',
    ),
    trackId: TrackReference.optional().describe('Insert a new Simpler on this track'),
    chainId: ChainReference.optional().describe('Insert a new Simpler in this rack chain'),
    index: z
      .number()
      .finite()
      .int()
      .min(0)
      .optional()
      .describe('Position of a new Simpler in its device chain (default 0)'),
  })
  .strict()
  .refine(
    (args) =>
      [args.deviceId, args.trackId, args.chainId].filter((target) => target !== undefined)
        .length === 1,
    'Name exactly one of deviceId, trackId or chainId',
  );

export const loadSampleTool = defineTool({
  name: 'live_load_sample',
  title: 'Load sample into Simpler',
  description:
    'Load an audio file into a Simpler without the browser. Name exactly one target: deviceId replaces the ' +
    'sample of an existing Simpler; trackId or chainId first inserts a new Simpler (at index, default 0) and ' +
    'then loads the file into it. By default the file is first copied into the project folder ' +
    '(importIntoProject) and the Simpler loads the copy. The path is checked before anything is changed: ' +
    'absolute, existing file, audio extension (.wav .aif .aiff .flac .mp3 .ogg .m4a). Replacing a sample is ' +
    'one write; inserting a Simpler and loading it are two writes, so expected to be two undo steps (not ' +
    'verified); whether undo removes the imported copy is not verified. If the load ' +
    'fails after a new Simpler was inserted, the new Simpler is deleted again (best effort) and the error says whether that worked, ' +
    'naming the copy and, when the delete failed, the Simpler. A MIDI track holds one instrument, so trackId is refused up front ' +
    'when the track already has one (the error names it; use deviceId to swap its sample). Third-party plug-ins ' +
    'cannot be loaded this way. Returns the Simpler reference, its name and samplePath.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: with trackId or chainId each call inserts another Simpler.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const result = await runLoadSample(bridge, {
      filePath: args.filePath,
      importIntoProject: args.importIntoProject,
      deviceId: args.deviceId,
      trackId: args.trackId,
      chainId: args.chainId,
      index: args.index,
    });
    const data = {
      deviceId: result.device.id,
      name: result.device.name,
      samplePath: result.device.samplePath ?? null,
      inserted: result.inserted,
      ...importFields(result),
    };
    return ok(
      data,
      (result.inserted
        ? 'Inserted a Simpler and loaded the sample into it.'
        : 'Replaced the sample of the Simpler.') + importNote(result),
    );
  },
});
