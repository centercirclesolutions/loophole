/**
 * `live_build_drum_kit` (write).
 *
 * Build a Drum Rack on a MIDI track from {note, filePath} pairs: one chain per pair, each
 * holding a Simpler with the file loaded.
 */

import { z } from 'zod';

import { MAX_DRUM_PADS, runBuildDrumKit } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';
import { FilePath, ImportFlag, importFields, importNote } from './shape.js';

const inputSchema = z
  .object({
    trackId: TrackReference,
    pads: z
      .array(
        z
          .object({
            note: z
              .number()
              .int()
              .min(0)
              .max(127)
              .describe(
                'MIDI note that triggers the pad, 0 to 127 (36 is C1, the first standard pad)',
              ),
            filePath: FilePath,
          })
          .strict(),
      )
      .min(1)
      .max(MAX_DRUM_PADS)
      .describe('One entry per pad; each note at most once'),
    index: z
      .number()
      .finite()
      .int()
      .min(0)
      .optional()
      .describe("Position of the new Drum Rack in the track's device chain (default 0)"),
    importIntoProject: ImportFlag,
  })
  .strict();

export const buildDrumKitTool = defineTool({
  name: 'live_build_drum_kit',
  title: 'Build drum kit',
  description:
    'Build a new Drum Rack on a regular MIDI track from {note, filePath} pairs: one pad (chain) per pair, ' +
    'triggered by note, each holding a Simpler with the file loaded. Pads are built in note order. Everything ' +
    'that can be checked without Live is checked first and nothing is changed if it fails: note range and ' +
    'duplicate notes, every path (absolute, existing file, audio extension .wav .aif .aiff .flac .mp3 .ogg ' +
    '.m4a), and the track kind (an audio, return or main track gives WRONG_TYPE). A MIDI track holds one ' +
    'instrument, so a track that already has one (a Drum Rack from an earlier build, a Simpler, an Operator) is refused with BAD_INPUT naming it; ' +
    'build on a new MIDI track. Files ' +
    'are copied into the project folder first by default (importIntoProject), each distinct file once, ' +
    'and the Simplers load the copies. The build is many separate writes (insert the rack, then per pad ' +
    'insert a chain, set its note, insert a Simpler, load the sample); the undo step count is not ' +
    'verified, so undo until the rack is gone and check with live_list_devices. If Live refuses a step ' +
    "part way, the error is SDK_REJECTED with Live's message and names the pad it stopped at, the chain and " +
    'Simpler that pad had made, and the Drum Rack it left, which you can delete with ' +
    'live_delete_device (a failed pad is not cleaned up automatically). It always creates a new rack; it does not add pads to an existing one. A large ' +
    'kit takes a while: once the checks pass, Live shows its progress dialog with the pad being built (it ' +
    "blocks Live's UI until the build ends), and cancelling that dialog stops the build between steps with " +
    'SDK_REJECTED, leaving the Drum Rack and the pads built so far, which the error names. Returns the rack ' +
    'reference and, per pad, note, chain reference and Simpler reference.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const result = await runBuildDrumKit(bridge, {
      trackId: args.trackId,
      pads: args.pads,
      index: args.index,
      importIntoProject: args.importIntoProject,
      withProgress: (title, work) => bridge.withProgress(title, work),
    });
    const data = {
      trackId: result.trackId,
      rackId: result.rackId,
      existingChainCount: result.existingChainCount,
      importedFiles: result.importedFiles,
      ...importFields(result),
      pads: result.pads.map((pad) => ({
        note: pad.note,
        chainId: pad.chainId,
        deviceId: pad.deviceId,
      })),
    };
    return ok(
      data,
      `Built a Drum Rack with ${String(result.pads.length)} pad(s).${importNote(result)}`,
    );
  },
});
