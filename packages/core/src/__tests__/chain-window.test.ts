/** The chain window of listDevices: top-level racks page, nested racks start at their first chain. */

import { describe, expect, it } from 'vitest';

import { FakeLiveBridge } from '../fake-live-bridge.js';
import type { FakeRackSpec } from '../fake-live-bridge.js';
import { chainWindowRange } from '../transforms/chains.js';

function padsWithNestedRacks(pads: number): FakeRackSpec {
  return {
    drum: true,
    chains: Array.from({ length: pads }, (_, i) => ({
      receivingNote: 36 + i,
      devices: [{ chains: [{ devices: ['Simpler'] }, { devices: ['Simpler'] }] }],
    })),
  };
}

describe('chainWindowRange', () => {
  it('a top-level rack starts at the offset, a nested rack at 0', () => {
    expect(chainWindowRange(0, 100, { chainOffset: 10, chainLimit: 5 })).toEqual({
      start: 10,
      end: 15,
    });
    expect(chainWindowRange(1, 100, { chainOffset: 10, chainLimit: 5 })).toEqual({
      start: 0,
      end: 5,
    });
  });

  it('clamps to the chain count and defaults to every chain', () => {
    expect(chainWindowRange(0, 8, { chainOffset: 6, chainLimit: 5 })).toEqual({ start: 6, end: 8 });
    expect(chainWindowRange(0, 8, { chainOffset: 99 })).toEqual({ start: 8, end: 8 });
    expect(chainWindowRange(2, 8)).toEqual({ start: 0, end: 8 });
  });
});

describe('listDevices window on the fake', () => {
  it('pages the top-level rack but lists the chains of a nested rack in a later pad', () => {
    const { bridge, trackId } = FakeLiveBridge.withRack(padsWithNestedRacks(32));
    const rack = bridge.listDevices(trackId, {
      includeChains: true,
      chainOffset: 16,
      chainLimit: 4,
    })[0]!;
    expect(rack.chainCount).toBe(32);
    expect(rack.chains!.map((chain) => chain.index)).toEqual([16, 17, 18, 19]);
    const inner = rack.chains![0]!.devices[0]!;
    expect(inner.chainCount).toBe(2);
    expect(inner.chains).toHaveLength(2);
  });

  it('limits a nested rack to the limit too, and lists everything without a window', () => {
    const { bridge, trackId } = FakeLiveBridge.withRack(padsWithNestedRacks(3));
    const limited = bridge.listDevices(trackId, { includeChains: true, chainLimit: 1 })[0]!;
    expect(limited.chains).toHaveLength(1);
    expect(limited.chains![0]!.devices[0]!.chains).toHaveLength(1);
    expect(limited.chains![0]!.devices[0]!.chainCount).toBe(2);
    const all = bridge.listDevices(trackId, { includeChains: true })[0]!;
    expect(all.chains).toHaveLength(3);
  });
});
