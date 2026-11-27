/**
 * `live_get_last_selection` (read).
 *
 * The SDK has no getter for what the user has selected. The user points at something by
 * right-clicking it in Live and choosing "Send to Loophole"; the extension stores that
 * selection and this tool reads it back, with every reference re-resolved against the Set as
 * it is now. Nothing is written to Live, so there is no undo step.
 */

import { z } from 'zod';
import { resolveLastSelection } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';

const inputSchema = z.object({}).strict();

export const getLastSelectionTool = defineTool({
  name: 'live_get_last_selection',
  title: 'Get last selection',
  description:
    'Read what the user last pointed at with "Send to Loophole". The user right-clicks in Live and ' +
    'chooses "Send to Loophole" on: an Arrangement time selection (audio or MIDI track), a selection of ' +
    'Session clip slots, a single clip slot, a clip, a track, a scene, a Drum Rack, a Simpler or a sample. ' +
    'Use this to resolve "this region", "these clips", "this track" or "this Drum Rack". The result carries ' +
    'kind (arrangement, clip-slots, track, clip, scene, device or sample), ' +
    'menuScope, sequence (1 for the first send of this Live session, +1 per send), sentAt, ageSeconds, and ' +
    'the selection with references resolved to current names: for an Arrangement selection startBeat, ' +
    'endBeat and the selected tracks (trackId, name, kind; a take lane also carries takeLane as it was ' +
    'when sent); for clip slots each slotId with its track, scene index and clip (or null if empty); for a ' +
    'track, clip or scene its reference and name; for a Drum Rack or Simpler (kind device) deviceId, name, ' +
    'type (drum-rack or simpler), the track it sits on (trackId, track, trackRole) and chainId when it sits in ' +
    'a rack chain such as a Drum Rack pad (null on the track itself), so deviceId works with ' +
    'live_get_device_params, live_load_sample and the other device tools; for a sample (kind sample) the ' +
    'Simpler that holds it (deviceId, device) and its current samplePath, because the SDK gives a sample no ' +
    'reference of its own (load a different one into that Simpler with live_load_sample). stale is true, with staleReasons, when any reference no ' +
    'longer resolves (the object was deleted after the send); that entry is marked stale and has no ' +
    'name. A selection is a snapshot from the click: the Set may have changed since, so check ageSeconds ' +
    'and sequence before acting on an old one. If nothing was sent this session the result is sent: false ' +
    'with a message telling the user to right-click and choose "Send to Loophole"; that is not an error. ' +
    'Read-only, and the Set is not changed. The selection is held in memory only and does not survive ' +
    'restarting Live or reloading the extension.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (_args, bridge) => {
    const result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) return ok({ ...result }, result.message);
    const what =
      result.kind === 'arrangement'
        ? `Arrangement selection, beats ${String(result.arrangement?.startBeat)} to ${String(result.arrangement?.endBeat)} on ${String(result.arrangement?.tracks.length)} track(s)`
        : result.kind === 'clip-slots'
          ? `${String(result.clipSlots?.slots.length)} clip slot(s)`
          : result.kind === 'device'
            ? `the ${result.device?.type ?? 'device'} "${result.device?.name ?? 'unknown'}"`
            : result.kind === 'sample'
              ? `the sample of the Simpler "${result.sample?.device ?? 'unknown'}"`
              : `a ${result.kind}`;
    const staleNote = result.stale ? ` STALE: ${result.staleReasons.join(' ')}` : '';
    return ok(
      { ...result },
      `Last selection #${String(result.sequence)} (${String(result.ageSeconds)} s ago): ${what}.${staleNote}`,
    );
  },
});
