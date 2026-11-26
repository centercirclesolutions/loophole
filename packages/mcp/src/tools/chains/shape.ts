/** The wire shape of one chain mixer, shared by live_get_chain_mixer and live_set_chain_mixer. */

import type { ChainMixerInfo, DeviceParamInfo } from '@othmanadi/loophole-core';

function param(info: DeviceParamInfo): Record<string, unknown> {
  return {
    paramId: info.id,
    value: info.value,
    min: info.min,
    max: info.max,
    defaultValue: info.defaultValue,
  };
}

export function shapeChainMixer(mixer: ChainMixerInfo): Record<string, unknown> {
  return {
    chainId: mixer.chainId,
    index: mixer.index,
    ...(mixer.receivingNote === undefined ? {} : { receivingNote: mixer.receivingNote }),
    volume: param(mixer.volume),
    panning: param(mixer.panning),
    sends: mixer.sends.map((send) => ({ index: send.sendIndex, name: send.name, ...param(send) })),
  };
}
