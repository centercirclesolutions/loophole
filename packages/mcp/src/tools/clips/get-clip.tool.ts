/**
 * `live_get_clip` (read).
 *
 * One clip's full geometry and flags, without its notes (use live_get_notes for those).
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ClipReference } from '../../schemas/primitives.js';

/** Most warp markers one result lists; a long recording can have thousands. */
const MAX_WARP_MARKERS = 200;

const inputSchema = z
  .object({
    clipId: ClipReference,
    includeWarpMarkers: z
      .boolean()
      .optional()
      .describe(
        'Audio clips only: list the warp markers (default true). Pass false to skip them for a clip with many.',
      ),
  })
  .strict();

export const getClipTool = defineTool({
  name: 'live_get_clip',
  title: 'Get clip',
  description:
    'Read one clip reference (Session or Arrangement): location, kind (midi / audio), name, color, muted, ' +
    'looping, start and end beats, length, loop start and end, and the start and end markers (the content ' +
    'bounds inside the clip, in beats). A Session clip also returns its slotId and sceneIndex. An audio clip ' +
    'also returns warping, warpMode (beats, tones, texture, repitch, complex, complex-pro, or unknown for a ' +
    'mode this server does not recognise), warpMarkerCount and warpMarkers: each marker pairs sampleTime (a ' +
    'position in the source audio) with beatTime (its position in the clip, in beats), so evenly spaced pairs ' +
    'mean a constant tempo and the spacing gives the loop native tempo. At most 200 markers are listed ' +
    '(warpMarkersTruncated says when more exist); pass includeWarpMarkers false to leave them out. Notes ' +
    'are not included: use live_get_notes.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: (args, bridge) => {
    const clip = bridge.getClip(args.clipId);
    const markers =
      clip.kind === 'audio' && args.includeWarpMarkers !== false
        ? bridge.getWarpMarkers(args.clipId)
        : undefined;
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
      startMarker: clip.startMarker,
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
      ...(markers === undefined
        ? {}
        : {
            warpMarkers: markers.slice(0, MAX_WARP_MARKERS).map((marker) => ({
              sampleTime: marker.sampleTime,
              beatTime: marker.beatTime,
            })),
            warpMarkersTruncated: markers.length > MAX_WARP_MARKERS,
          }),
    };
    return Promise.resolve(ok(data, `Clip "${clip.name}" (${clip.kind}, ${clip.location}).`));
  },
});
