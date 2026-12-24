/**
 * Pure variation and octave transforms over {@link NoteDTO}[]: no I/O, no bridge, no SDK.
 *
 * `varyNotes` changes a share of a clip's notes, each in one of five ways. The random
 * source is injected, so a seeded run repeats exactly.
 */

import type { NoteDTO, Scale } from '../dtos.js';
import { badInput } from '../errors.js';
import { assertValidNotes, MAX_PITCH, MIN_PITCH } from './notes.js';

/**
 * How one note can change:
 *  - `thin`: remove it;
 *  - `fill`: repeat it one grid cell later;
 *  - `melody`: move it one or two scale steps;
 *  - `rhythm`: move it one grid cell earlier or later;
 *  - `accents`: play it louder or softer.
 */
export const VARIATION_KINDS = ['thin', 'fill', 'melody', 'rhythm', 'accents'] as const;
export type VariationKind = (typeof VARIATION_KINDS)[number];

export interface VariationOpts {
  /** Chance of each note being changed, above 0 up to 1. */
  readonly amount: number;
  readonly kinds: readonly VariationKind[];
  /** Clip length in beats. No note starts at or runs past it. */
  readonly lengthBeats: number;
  /** Grid cell in beats, the step of `fill` and `rhythm`. */
  readonly cellBeats: number;
  /** The scale `melody` moves in. No intervals means semitone steps. */
  readonly scale: Scale;
}

const EPSILON = 1e-6;
const DEFAULT_VELOCITY = 100;
const FILL_VELOCITY = 0.8;
const MIN_ACCENT = 10;
const MAX_ACCENT = 30;

/** Whether a note of `pitch` other than `self` sounds anywhere in [start, end). */
function clashes(
  notes: readonly NoteDTO[],
  self: NoteDTO,
  pitch: number,
  start: number,
  end: number,
): boolean {
  return notes.some(
    (note) =>
      note !== self &&
      note.pitch === pitch &&
      note.startTime < end - EPSILON &&
      note.startTime + note.duration > start + EPSILON,
  );
}

/** The pitch `steps` scale steps above (or below) `pitch`, or null outside 0..127. */
function scaleStep(pitch: number, steps: number, scale: Scale): number | null {
  const members = new Set(scale.intervals.map((i) => (((scale.root + i) % 12) + 12) % 12));
  const direction = Math.sign(steps);
  let remaining = Math.abs(steps);
  let at = pitch;
  while (remaining > 0) {
    at += direction;
    if (at < MIN_PITCH || at > MAX_PITCH) return null;
    if (members.size === 0 || members.has(at % 12)) remaining -= 1;
  }
  return at;
}

/** What replaces `note`, or null when this change does not fit there. */
function change(
  note: NoteDTO,
  kind: VariationKind,
  all: readonly NoteDTO[],
  opts: VariationOpts,
  rng: () => number,
): readonly NoteDTO[] | null {
  const { cellBeats: cell, lengthBeats } = opts;
  const end = note.startTime + note.duration;
  // The first note position anchors the clip: it is never removed or moved in time.
  const isDownbeat = note.startTime < EPSILON;
  switch (kind) {
    case 'thin':
      return isDownbeat ? null : [];
    case 'fill': {
      const start = note.startTime + cell;
      const longer = note.duration > cell + EPSILON;
      const duration = longer ? note.duration - cell : note.duration;
      if (start + duration > lengthBeats + EPSILON) return null;
      if (clashes(all, note, note.pitch, start, start + duration)) return null;
      const velocity = Math.max(1, Math.round((note.velocity ?? DEFAULT_VELOCITY) * FILL_VELOCITY));
      return [
        longer ? { ...note, duration: cell } : note,
        { ...note, startTime: start, duration, velocity },
      ];
    }
    case 'melody': {
      const steps = (rng() < 0.5 ? -1 : 1) * (rng() < 0.7 ? 1 : 2);
      const pitch = scaleStep(note.pitch, steps, opts.scale);
      if (pitch === null || clashes(all, note, pitch, note.startTime, end)) return null;
      return [{ ...note, pitch }];
    }
    case 'rhythm': {
      if (isDownbeat) return null;
      const shift = rng() < 0.5 ? -cell : cell;
      const start = note.startTime + shift;
      if (start < -EPSILON || end + shift > lengthBeats + EPSILON) return null;
      if (clashes(all, note, note.pitch, start, end + shift)) return null;
      return [{ ...note, startTime: Math.max(0, start) }];
    }
    case 'accents': {
      const by = MIN_ACCENT + rng() * (MAX_ACCENT - MIN_ACCENT);
      const from = note.velocity ?? DEFAULT_VELOCITY;
      const to = Math.round(from + (rng() < 0.5 ? -by : by));
      return [{ ...note, velocity: Math.min(127, Math.max(1, to)) }];
    }
  }
}

/**
 * One variation of `notes`. Each note, in time order, is changed with probability `amount`
 * by one of `kinds`, picked evenly; a change that does not fit (it would leave the clip or
 * land on a note of the same pitch) leaves the note as it was. Notes at the clip start are
 * never removed or moved in time. The input is not mutated.
 */
export function varyNotes(
  notes: readonly NoteDTO[],
  opts: VariationOpts,
  rng: () => number,
): NoteDTO[] {
  assertValidNotes(notes);
  if (!(opts.amount > 0 && opts.amount <= 1)) {
    throw badInput(`Variation amount ${String(opts.amount)} must be above 0 and at most 1.`);
  }
  if (opts.kinds.length === 0) throw badInput('Give at least one kind of variation.');
  if (!(opts.lengthBeats > 0) || !(opts.cellBeats > 0)) {
    throw badInput('A variation needs a positive clip length and grid cell.');
  }
  const order = [...notes].sort((a, b) => a.startTime - b.startTime || a.pitch - b.pitch);
  let current: readonly NoteDTO[] = order;
  for (const note of order) {
    if (rng() >= opts.amount) continue;
    const kind = opts.kinds[Math.floor(rng() * opts.kinds.length)]!;
    const replacement = change(note, kind, current, opts, rng);
    if (replacement === null) continue;
    current = current.flatMap((other) => (other === note ? replacement : [other]));
  }
  return current
    .map((note) => ({ ...note }))
    .sort((a, b) => a.startTime - b.startTime || a.pitch - b.pitch);
}

/**
 * Move every note by whole octaves. A note that would leave 0..127 is left out and counted:
 * clamping it, as `transposeNotes` does, would turn it into a different note.
 */
export function shiftOctaves(
  notes: readonly NoteDTO[],
  octaves: number,
): { readonly notes: NoteDTO[]; readonly outOfRange: number } {
  assertValidNotes(notes);
  if (!Number.isInteger(octaves)) throw badInput('octaves must be a whole number.');
  const shifted = notes
    .map((note) => ({ ...note, pitch: note.pitch + 12 * octaves }))
    .filter((note) => note.pitch >= MIN_PITCH && note.pitch <= MAX_PITCH);
  return { notes: shifted, outOfRange: notes.length - shifted.length };
}
