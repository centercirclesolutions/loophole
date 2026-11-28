/** The wire shape of one track's mixer, shared by live_get_mixer and live_set_mixer. */

import {
  isMeasuredVolumeRange,
  paramValueToDb,
  type DeviceParamInfo,
  type TrackMixerInfo,
} from '@othmanadi/loophole-core';

function param(info: DeviceParamInfo): Record<string, unknown> {
  return {
    paramId: info.id,
    value: info.value,
    min: info.min,
    max: info.max,
    defaultValue: info.defaultValue,
  };
}

/**
 * Volume as `param` plus `volumeDb` when the parameter has the 0..1 range the fader curve
 * was measured on (null means -Infinity, i.e. value 0). Rounded to 0.01 dB. A parameter with
 * any other range gets no `volumeDb` key.
 */
export function volumeParam(info: DeviceParamInfo): Record<string, unknown> {
  const base = param(info);
  if (!isMeasuredVolumeRange(info)) return base;
  const db = paramValueToDb(info.value);
  return { ...base, volumeDb: Number.isFinite(db) ? Math.round(db * 100) / 100 + 0 : null };
}

/**
 * A track's fader and pan as plain numbers: `volume` and `panning` in Live's internal
 * units, and `volumeDb` (null means -Infinity) when the volume has the measured 0..1 range.
 * The compact form `live_list_tracks` uses; the full parameter shape is {@link shapeMixer}.
 */
export function shapeLevels(mixer: TrackMixerInfo): Record<string, unknown> {
  const { volume } = mixer;
  const db = isMeasuredVolumeRange(volume) ? paramValueToDb(volume.value) : undefined;
  return {
    volume: volume.value,
    ...(db === undefined
      ? {}
      : { volumeDb: Number.isFinite(db) ? Math.round(db * 100) / 100 + 0 : null }),
    panning: mixer.panning.value,
  };
}

/** One track's mixer: volume, panning, and each send with the return track it feeds. */
export function shapeMixer(mixer: TrackMixerInfo): Record<string, unknown> {
  return {
    trackId: mixer.trackId,
    name: mixer.name,
    role: mixer.role,
    volume: volumeParam(mixer.volume),
    panning: param(mixer.panning),
    sends: mixer.sends.map((send) => ({
      index: send.sendIndex,
      name: send.name,
      ...param(send),
      returnTrackId: send.returnTrackId,
      returnTrackName: send.returnTrackName,
    })),
  };
}

export const DEFAULT_LIMIT = 25;

export interface MixerPage {
  readonly tracks: Record<string, unknown>[];
  readonly totalTracks: number;
  readonly regularTotal: number;
  readonly offset: number;
  readonly returnedRegular: number;
  /** Return and main tracks in the page; they are always included. */
  readonly otherTracks: number;
  /** Offset of the next page of regular tracks, or null on the last page. */
  readonly nextOffset: number | null;
}

/**
 * Page the full mixer list: `limit` regular tracks from `offset`, shrunk until the
 * serialized page fits `budgetBytes` (at least one regular track while any remain), then
 * every return track and the main track. A serialized entry is never cut, so a page can
 * never carry an empty or partial entry, and return and main tracks never fall off the end.
 */
export function pageMixers(
  mixers: readonly TrackMixerInfo[],
  options: { offset: number; limit: number; budgetBytes: number },
): MixerPage {
  const regular = mixers.filter((mixer) => mixer.role === 'track');
  const others = mixers.filter((mixer) => mixer.role !== 'track').map(shapeMixer);
  const offset = Math.min(options.offset, regular.length);
  const candidates = regular.slice(offset, offset + options.limit).map(shapeMixer);
  const othersBytes = JSON.stringify(others).length;
  let count = candidates.length;
  let used = othersBytes + 2;
  const sizes = candidates.map((entry) => JSON.stringify(entry).length + 1);
  let kept = 0;
  for (let index = 0; index < count; index += 1) {
    const size = sizes[index] ?? 0;
    if (kept > 0 && used + size > options.budgetBytes) break;
    used += size;
    kept += 1;
  }
  count = kept;
  const end = offset + count;
  return {
    tracks: [...candidates.slice(0, count), ...others],
    totalTracks: mixers.length,
    regularTotal: regular.length,
    offset,
    returnedRegular: count,
    otherTracks: others.length,
    nextOffset: end < regular.length ? end : null,
  };
}
