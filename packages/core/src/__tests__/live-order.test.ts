/** The pure rules the Live adapter shares with the fake: cue point order, send labels, warp names. */

import { describe, expect, it } from 'vitest';

import { FakeLiveBridge } from '../fake-live-bridge.js';
import { mapSendsToReturns, nameWarpMode, sortCuePointsByTime } from '../transforms/live-order.js';

describe('sortCuePointsByTime', () => {
  it('orders by time and keeps the SDK order for equal times', () => {
    const sorted = sortCuePointsByTime([
      { time: 16, tag: 'c' },
      { time: 0, tag: 'a' },
      { time: 16, tag: 'd' },
      { time: 8, tag: 'b' },
    ]);
    expect(sorted.map((p) => p.tag)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('does not change its input', () => {
    const input = [{ time: 2 }, { time: 1 }];
    sortCuePointsByTime(input);
    expect(input.map((p) => p.time)).toEqual([2, 1]);
  });
});

describe('mapSendsToReturns', () => {
  it('maps a regular track send i to return i', () => {
    expect(mapSendsToReturns({ role: 'track', sendCount: 3, returnCount: 3 })).toEqual([0, 1, 2]);
  });

  it('leaves a regular track unlabelled when the counts disagree', () => {
    expect(mapSendsToReturns({ role: 'track', sendCount: 2, returnCount: 3 })).toEqual([
      null,
      null,
    ]);
    expect(mapSendsToReturns({ role: 'track', sendCount: 4, returnCount: 3 })).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('layout A: a return track that lists a slot for every return keeps the identity map', () => {
    expect(
      mapSendsToReturns({ role: 'return', sendCount: 3, returnCount: 3, ownReturnIndex: 1 }),
    ).toEqual([0, 1, 2]);
  });

  it('layout B: a return track without its own slot skips its own index', () => {
    // Returns A, B, C. B has two sends: they feed A and C, not A and B.
    expect(
      mapSendsToReturns({ role: 'return', sendCount: 2, returnCount: 3, ownReturnIndex: 1 }),
    ).toEqual([0, 2]);
    // The first return: its sends feed B and C.
    expect(
      mapSendsToReturns({ role: 'return', sendCount: 2, returnCount: 3, ownReturnIndex: 0 }),
    ).toEqual([1, 2]);
    // The last return: its sends feed A and B.
    expect(
      mapSendsToReturns({ role: 'return', sendCount: 2, returnCount: 3, ownReturnIndex: 2 }),
    ).toEqual([0, 1]);
  });

  it('does not guess for a return track with any other count, or an unknown own index', () => {
    expect(
      mapSendsToReturns({ role: 'return', sendCount: 1, returnCount: 3, ownReturnIndex: 1 }),
    ).toEqual([null]);
    expect(mapSendsToReturns({ role: 'return', sendCount: 2, returnCount: 3 })).toEqual([
      null,
      null,
    ]);
    expect(
      mapSendsToReturns({ role: 'return', sendCount: 2, returnCount: 3, ownReturnIndex: -1 }),
    ).toEqual([null, null]);
  });

  it('never labels the main track', () => {
    expect(mapSendsToReturns({ role: 'main', sendCount: 0, returnCount: 2 })).toEqual([]);
    expect(mapSendsToReturns({ role: 'main', sendCount: 2, returnCount: 2 })).toEqual([null, null]);
  });
});

describe('nameWarpMode', () => {
  // Stand-ins for the SDK enum, which skips 5 like the real one.
  const KNOWN = [
    [0, 'beats'],
    [1, 'tones'],
    [2, 'texture'],
    [3, 'repitch'],
    [4, 'complex'],
    [6, 'complex-pro'],
  ] as const;

  it('names every known mode', () => {
    expect(KNOWN.map(([value]) => nameWarpMode(value, KNOWN))).toEqual(KNOWN.map(([, n]) => n));
  });

  it('reports an unrecognised mode as unknown, never as beats', () => {
    expect(nameWarpMode(5, KNOWN)).toBe('unknown');
    expect(nameWarpMode(99, KNOWN)).toBe('unknown');
    expect(nameWarpMode(-1, KNOWN)).toBe('unknown');
  });
});

describe('the fake follows the same rules', () => {
  it('lists cue points by time although it stores them in creation order', async () => {
    const bridge = FakeLiveBridge.seeded();
    await bridge.createCuePoint(32);
    await bridge.createCuePoint(8);
    await bridge.createCuePoint(16);
    expect(bridge.listCuePoints().map((c) => c.time)).toEqual([8, 16, 32]);
  });

  it('labels regular-track sends by return order and leaves return tracks without sends', async () => {
    const bridge = FakeLiveBridge.seeded();
    const mixers = await bridge.listMixer();
    const bass = mixers.find((m) => m.name === 'Bass');
    expect(bass?.sends.map((s) => s.returnTrackName)).toEqual(['A-Reverb', 'B-Delay']);
    expect(mixers.filter((m) => m.role !== 'track').every((m) => m.sends.length === 0)).toBe(true);
  });
});
