import { describe, expect, it } from 'vitest';

import type { NoteDTO } from '../dtos.js';
import {
  shiftOctaves,
  VARIATION_KINDS,
  type VariationKind,
  varyNotes,
} from '../transforms/variation.js';

/** A small seeded generator, so each case repeats. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const C_MINOR = { root: 0, intervals: [0, 2, 3, 5, 7, 8, 10] };
const LINE: readonly NoteDTO[] = [
  { pitch: 60, startTime: 0, duration: 0.5, velocity: 100 },
  { pitch: 63, startTime: 1, duration: 0.25, velocity: 90 },
  { pitch: 67, startTime: 2, duration: 1, velocity: 80 },
  { pitch: 60, startTime: 3.5, duration: 0.5, velocity: 100 },
];
const vary = (kinds: readonly VariationKind[], seed: number, amount = 1, notes = LINE) =>
  varyNotes(
    notes,
    { amount, kinds, lengthBeats: 4, cellBeats: 0.25, scale: C_MINOR },
    seeded(seed),
  );

describe('varyNotes', () => {
  it('keeps every note legal, inside the clip and clear of its own pitch, and never mutates', () => {
    const before = structuredClone(LINE);
    for (let seed = 1; seed <= 300; seed += 1) {
      const out = vary(VARIATION_KINDS, seed);
      for (const [i, note] of out.entries()) {
        expect(note.pitch).toBeGreaterThanOrEqual(0);
        expect(note.pitch).toBeLessThanOrEqual(127);
        expect(C_MINOR.intervals).toContain(note.pitch % 12);
        expect(note.velocity).toBeGreaterThanOrEqual(1);
        expect(note.velocity).toBeLessThanOrEqual(127);
        expect(note.startTime).toBeGreaterThanOrEqual(0);
        expect(note.startTime + note.duration).toBeLessThanOrEqual(4 + 1e-6);
        for (const other of out.slice(i + 1)) {
          const overlap =
            other.pitch === note.pitch &&
            other.startTime < note.startTime + note.duration - 1e-6 &&
            note.startTime < other.startTime + other.duration - 1e-6;
          expect(overlap, `seed ${String(seed)}`).toBe(false);
        }
      }
    }
    expect(LINE).toEqual(before);
  });

  it('repeats for one seed', () => {
    expect(vary(VARIATION_KINDS, 9, 0.5)).toEqual(vary(VARIATION_KINDS, 9, 0.5));
  });

  it('thin removes everything but the notes at the start', () => {
    expect(vary(['thin'], 1)).toEqual([LINE[0]]);
  });

  it('fill splits a long note, repeats a short one softer, and skips one with no room', () => {
    const out = vary(['fill'], 1);
    expect(out.filter((n) => n.pitch === 67)).toEqual([
      { pitch: 67, startTime: 2, duration: 0.25, velocity: 80 },
      { pitch: 67, startTime: 2.25, duration: 0.75, velocity: 64 },
    ]);
    expect(out.filter((n) => n.pitch === 63)).toEqual([
      LINE[1],
      { pitch: 63, startTime: 1.25, duration: 0.25, velocity: 72 },
    ]);
    // A note exactly filling the end of the clip splits in place rather than running past it.
    expect(Math.max(...out.map((n) => n.startTime + n.duration))).toBe(4);
  });

  it('melody changes only pitch, by one or two scale steps', () => {
    for (let seed = 1; seed <= 50; seed += 1) {
      const out = vary(['melody'], seed, 1, [LINE[1]!]);
      expect([58, 60, 62, 65, 67]).toContain(out[0]!.pitch);
      expect(out[0]).toMatchObject({ startTime: 1, duration: 0.25, velocity: 90 });
    }
  });

  it('melody leaves a note at the edge of MIDI range where it is', () => {
    const top: NoteDTO = { pitch: 127, startTime: 0, duration: 1 };
    const pitches = new Set(
      Array.from({ length: 40 }, (_, seed) => vary(['melody'], seed, 1, [top])[0]!.pitch),
    );
    expect(Math.max(...pitches)).toBe(127);
  });

  it('rhythm moves a note one cell and leaves the start note alone', () => {
    const out = vary(['rhythm'], 3);
    expect(out[0]).toEqual(LINE[0]);
    const moved = out.find((n) => n.pitch === 63)!;
    expect(Math.abs(moved.startTime - 1)).toBeCloseTo(0.25);
  });

  it('rejects a bad amount, no kinds and a bad length', () => {
    expect(() => vary(['thin'], 1, 0)).toThrow(/amount/);
    expect(() => vary([], 1)).toThrow(/kind/);
    expect(() =>
      varyNotes(
        LINE,
        { amount: 1, kinds: ['thin'], lengthBeats: 0, cellBeats: 1, scale: C_MINOR },
        seeded(1),
      ),
    ).toThrow(/length/);
  });
});

describe('shiftOctaves', () => {
  it('moves whole octaves and leaves out, not clamps, notes outside MIDI range', () => {
    const low: NoteDTO = { pitch: 5, startTime: 0, duration: 1, velocity: 70 };
    expect(shiftOctaves([...LINE, low], -1)).toEqual({
      notes: LINE.map((n) => ({ ...n, pitch: n.pitch - 12 })),
      outOfRange: 1,
    });
    expect(() => shiftOctaves(LINE, 0.5)).toThrow(/whole/);
  });
});
