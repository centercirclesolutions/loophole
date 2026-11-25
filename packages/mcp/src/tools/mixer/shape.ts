/** The wire shape of one track's mixer, shared by live_get_mixer and live_set_mixer. */

import type { DeviceParamInfo, TrackMixerInfo } from '@othmanadi/loophole-core';

function param(info: DeviceParamInfo): Record<string, unknown> {
  return {
    paramId: info.id,
    value: info.value,
    min: info.min,
    max: info.max,
    defaultValue: info.defaultValue,
  };
}

/** One track's mixer: volume, panning, and each send with the return track it feeds. */
export function shapeMixer(mixer: TrackMixerInfo): Record<string, unknown> {
  return {
    trackId: mixer.trackId,
    name: mixer.name,
    role: mixer.role,
    volume: param(mixer.volume),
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
