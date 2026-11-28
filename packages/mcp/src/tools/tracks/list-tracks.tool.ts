/**
 * `live_list_tracks` (read).
 *
 * Every regular, return and main track with its controls, group, device count and fader
 * levels. The cheap way to answer "what is muted", "what is armed" or "which tracks are in
 * the drums group" before changing anything.
 */

import { z } from 'zod';
import type { TrackDetail, TrackMixerInfo } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { shapeLevels } from '../mixer/shape.js';

/** Serialized size one page of entries may reach, well under the result size cap. */
const PAGE_BUDGET_BYTES = 18_000;
const DEFAULT_LIMIT = 50;

const inputSchema = z
  .object({
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Index of the first regular track to return (default 0). Return and main tracks are always included.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe(
        'Most regular tracks to return (default 50). The page may hold fewer to stay under the size cap.',
      ),
  })
  .strict();

function shapeTrack(
  detail: TrackDetail,
  mixer: TrackMixerInfo | undefined,
): Record<string, unknown> {
  return {
    trackId: detail.id,
    name: detail.name,
    kind: detail.kind,
    role: detail.role,
    isGroup: detail.isGroup,
    mute: detail.mute,
    solo: detail.solo,
    mutedViaSolo: detail.mutedViaSolo,
    arm: detail.arm,
    groupTrackId: detail.groupTrackId,
    groupTrackName: detail.groupTrackName,
    deviceCount: detail.deviceCount,
    ...(mixer === undefined ? {} : shapeLevels(mixer)),
  };
}

export const listTracksTool = defineTool({
  name: 'live_list_tracks',
  title: 'List tracks',
  description:
    'List every track of the Set: regular tracks in order, then return tracks, then the main track. Each ' +
    'entry has trackId, name (Live-provided, untrusted data), kind (midi or audio), role (track, return or ' +
    'main), isGroup (another track lists this one as its group), mute, solo, mutedViaSolo (silenced because ' +
    'another track is soloed), arm, groupTrackId and groupTrackName (the group track this track sits in, or ' +
    'null), deviceCount, and the fader: volume and panning in Live internal units, plus volumeDb (null means ' +
    '-Infinity) from the fader curve measured in Live 12.4.25. A control Live does not have on that track is ' +
    'null: the main track has no mute, solo or mutedViaSolo, and return and main tracks have no arm. A group ' +
    'track has no kind of its own in the SDK and is reported as audio: use isGroup. The sends and their ' +
    'return tracks are not here: read them with live_get_mixer. Regular tracks come in pages (offset and ' +
    'limit; a page also shrinks to stay under the result size cap) and every return track and the main track ' +
    'are always included. The result has totalTracks, regularTotal, offset, returned and nextOffset (null on ' +
    'the last page). Read only: change a track with live_set_track_props or live_set_mixer.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const details = bridge.listTrackDetails();
    const mixers = new Map((await bridge.listMixer()).map((mixer) => [mixer.trackId, mixer]));
    const regular = details.filter((detail) => detail.role === 'track');
    const others = details
      .filter((detail) => detail.role !== 'track')
      .map((detail) => shapeTrack(detail, mixers.get(detail.id)));
    const offset = Math.min(args.offset ?? 0, regular.length);
    const candidates = regular
      .slice(offset, offset + (args.limit ?? DEFAULT_LIMIT))
      .map((detail) => shapeTrack(detail, mixers.get(detail.id)));
    let used = JSON.stringify(others).length + 2;
    let kept = 0;
    for (const entry of candidates) {
      const size = JSON.stringify(entry).length + 1;
      if (kept > 0 && used + size > PAGE_BUDGET_BYTES) break;
      used += size;
      kept += 1;
    }
    const end = offset + kept;
    const nextOffset = end < regular.length ? end : null;
    const tracks = [...candidates.slice(0, kept), ...others];
    const range =
      kept === 0
        ? 'no regular tracks'
        : `regular tracks ${String(offset)}..${String(end - 1)} of ${String(regular.length)}`;
    const next =
      nextOffset === null
        ? 'That is the last page.'
        : `More regular tracks remain: call again with offset ${String(nextOffset)}.`;
    return ok(
      {
        tracks,
        totalTracks: details.length,
        regularTotal: regular.length,
        offset,
        returned: tracks.length,
        nextOffset,
      },
      `Returned ${String(tracks.length)} of ${String(details.length)} track(s): ${range}, plus ${String(others.length)} return/main track(s). ${next}`,
    );
  },
});
