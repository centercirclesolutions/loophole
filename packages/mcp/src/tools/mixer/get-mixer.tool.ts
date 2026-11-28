/**
 * `live_get_mixer` (read).
 *
 * Volume, panning and sends of one track, or of every track including the return tracks
 * and the main track.
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';
import { DEFAULT_LIMIT, pageMixers, shapeMixer } from './shape.js';

/** Serialized size one page of mixer entries may reach, well under the result size cap. */
const PAGE_BUDGET_BYTES = 18_000;

const inputSchema = z
  .object({
    trackId: TrackReference.optional().describe(
      'One track (regular, return or main). Omit it to read every track. Paging is ignored when set.',
    ),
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
      .max(100)
      .optional()
      .describe(
        'Most regular tracks to return (default 25). The page may hold fewer to stay under the size cap.',
      ),
  })
  .strict();

export const getMixerTool = defineTool({
  name: 'live_get_mixer',
  title: 'Get mixer',
  description:
    'Read the mixer of one track reference (regular, return or main), or of every track when trackId is ' +
    'omitted: regular tracks, then return tracks, then the main track. Each entry has trackId, name, role ' +
    '(track / return / main), volume and panning ({ paramId, value, min, max, defaultValue }), and sends ' +
    '(each with index, paramId, value, min, max and the returnTrackId and returnTrackName it feeds). Values ' +
    'are Live internal units, not dB, except volumeDb: volume also carries volumeDb, the fader level in dB ' +
    '(null means -Infinity, value 0), from the fader curve measured in Live 12.4.25 on 2026-11-26 (accurate to ' +
    'about 0.05 dB down to -48 dB, extrapolated below). ONLY TRACK VOLUME WAS MEASURED: volumeDb is also given ' +
    'for return and main tracks when their volume has the same 0..1 range, but that is an assumption, not a ' +
    'measurement. Sends have no dB. Send i feeding return i is how Live orders them but the SDK does not ' +
    'state it. The main track has no sends. Without trackId the regular tracks come in pages (offset and limit; ' +
    'a page also shrinks to stay under the result size cap) and every return track and the main track are ' +
    'always included, so they are never cut. The result has totalTracks, regularTotal, offset, returned and ' +
    'nextOffset (null on the last page), and the summary says how to fetch the next page. Write with ' +
    'live_set_mixer, or pass any paramId to live_set_param.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    if (args.trackId !== undefined) {
      const mixer = shapeMixer(await bridge.getTrackMixer(args.trackId));
      return ok({ tracks: [mixer] }, 'Mixer of 1 track.');
    }
    const page = pageMixers(await bridge.listMixer(), {
      offset: args.offset ?? 0,
      limit: args.limit ?? DEFAULT_LIMIT,
      budgetBytes: PAGE_BUDGET_BYTES,
    });
    const range =
      page.returnedRegular === 0
        ? 'no regular tracks'
        : `regular tracks ${String(page.offset)}..${String(page.offset + page.returnedRegular - 1)} of ${String(page.regularTotal)}`;
    const next =
      page.nextOffset === null
        ? 'That is the last page.'
        : `More regular tracks remain: call again with offset ${String(page.nextOffset)}.`;
    return ok(
      {
        tracks: page.tracks,
        totalTracks: page.totalTracks,
        regularTotal: page.regularTotal,
        offset: page.offset,
        returned: page.tracks.length,
        nextOffset: page.nextOffset,
      },
      `Returned ${String(page.tracks.length)} of ${String(page.totalTracks)} track(s): ${range}, plus ${String(page.otherTracks)} return/main track(s). ${next}`,
    );
  },
});
