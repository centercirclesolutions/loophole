/**
 * `live_get_clip` (read).
 *
 * One clip's full geometry and flags, without its notes (use live_get_notes for those).
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ClipReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ clipId: ClipReference }).strict();

export const getClipTool = defineTool({
  name: 'live_get_clip',
  title: 'Get clip',
  description:
    'Read one clip reference (Session or Arrangement): location, kind (midi / audio), name, color, muted, ' +
    'looping, start and end beats, length, loop start and end, and the end marker. A Session clip also ' +
    'returns its slotId and sceneIndex. An audio clip also returns warping, warpMode (beats, tones, texture, ' +
    'repitch, complex, complex-pro, or unknown for a mode this server does not recognise) and warpMarkerCount. Notes are not included: use live_get_notes.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: (args, bridge) => {
    const clip = bridge.getClip(args.clipId);
    const data = {
      clipId: args.clipId,
      location: clip.location,
      kind: clip.kind,
      name: clip.name,
      color: clip.color,
      muted: clip.muted,
      looping: clip.looping,
      startBeat: clip.startTime,
      endBeat: clip.endTime,
      lengthBeats: clip.duration,
      loopStart: clip.loopStart,
      loopEnd: clip.loopEnd,
      endMarker: clip.endMarker,
      ...(clip.location === 'session' ? { slotId: clip.slotId, sceneIndex: clip.sceneIndex } : {}),
      ...(clip.warping === undefined
        ? {}
        : {
            warping: clip.warping,
            ...(clip.warpMode === undefined ? {} : { warpMode: clip.warpMode }),
            ...(clip.warpMarkerCount === undefined
              ? {}
              : { warpMarkerCount: clip.warpMarkerCount }),
          }),
    };
    return Promise.resolve(ok(data, `Clip "${clip.name}" (${clip.kind}, ${clip.location}).`));
  },
});
