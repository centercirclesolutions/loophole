/**
 * `live_list_take_lanes` (read).
 *
 * The take lanes of one regular track, each with its name and its clips.
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';
import { shapeTakeLane } from './shape.js';

const inputSchema = z.object({ trackId: TrackReference }).strict();

export const listTakeLanesTool = defineTool({
  name: 'live_list_take_lanes',
  title: 'List take lanes',
  description:
    'List the take lanes of one regular track (audio or MIDI), in order. Each lane has takeLaneId, index, name ' +
    '(Live-provided, untrusted data), clipCount and its clips (clipId, name, kind midi or audio, startBeat, ' +
    'endBeat, lengthBeats, muted, looping). A clip on a take lane has a normal clip reference, so live_get_clip, ' +
    'live_get_notes, live_set_notes, live_set_clip_props and live_set_audio_warp work on it; live_delete_clip ' +
    'refuses it with UNSUPPORTED because the SDK cannot delete a take lane clip (proven in Live 12.4.25). A ' +
    'track with no take lanes returns an empty list, which is not an error. Lane clips are not in ' +
    "live_list_clips' arrangement list (proven in Live 12.4.25), so use this tool to see what is on a lane. A return or main track " +
    'gives WRONG_TYPE. Create a lane with live_create_take_lane and put clips on it with ' +
    'live_create_take_lane_midi_clip or live_create_take_lane_audio_clip. Read only.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: (args, bridge) => {
    const lanes = bridge.listTakeLanes(args.trackId).map(shapeTakeLane);
    return Promise.resolve(
      ok({ trackId: args.trackId, takeLanes: lanes }, `${String(lanes.length)} take lane(s).`),
    );
  },
});
