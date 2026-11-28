/** The wire shape of one chain mixer, shared by live_get_chain_mixer and live_set_chain_mixer. */

import type { ChainMixerInfo, DeviceParamInfo } from '@othmanadi/loophole-core';

import { volumeParam } from '../mixer/shape.js';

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
 * One chain's mixer. Volume carries `volumeDb` like a track's (the chain fader follows the
 * track fader curve, measured in Live 12.4.25 on 2026-11-28); pan and sends are internal units.
 */
export function shapeChainMixer(mixer: ChainMixerInfo): Record<string, unknown> {
  return {
    chainId: mixer.chainId,
    index: mixer.index,
    ...(mixer.receivingNote === undefined ? {} : { receivingNote: mixer.receivingNote }),
    volume: volumeParam(mixer.volume),
    panning: param(mixer.panning),
    sends: mixer.sends.map((send) => ({ index: send.sendIndex, name: send.name, ...param(send) })),
  };
}
