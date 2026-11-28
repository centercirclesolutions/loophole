/** The Arrangement tool handlers (clear range, delete clip), against the FakeLiveBridge. */

import { describe, expect, it } from 'vitest';

import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import {
  runClearArrangementRange,
  runCreateArrangementMidiClip,
  runDeleteClip,
} from '../handlers/arrangement.js';
import type { TrackId } from '../ids.js';

function track(bridge: FakeLiveBridge, name: string): TrackId {
  const found = bridge.listTracks().find((t) => t.name === name);
  if (found === undefined) throw new Error(`no track ${name}`);
  return found.id;
}

function arrangementCount(bridge: FakeLiveBridge, id: TrackId): number {
  return bridge.listClips(id).filter((c) => c.location === 'arrangement').length;
}

describe('runCreateArrangementMidiClip', () => {
  // Bass has one Arrangement clip at 0..8 in the seeded set; add one at 16..20 for gaps.
  async function fixture() {
    const bridge = FakeLiveBridge.seeded();
    const bass = track(bridge, 'Bass');
    await bridge.createArrangementMidiClip(bass, 16, 4);
    return { bridge, bass };
  }

  it('refuses every overlap shape with BAD_INPUT and writes nothing', async () => {
    const { bridge, bass } = await fixture();
    const shapes: [string, number, number][] = [
      ['starts inside an existing clip and runs past it', 4, 8],
      ['starts in a gap and ends inside an existing clip', 14, 4],
      ['covers an existing clip', 15, 6],
      ['sits inside an existing clip', 17, 1],
      ['identical to an existing clip', 16, 4],
    ];
    const before = bridge.transactionCount;
    for (const [label, start, length] of shapes) {
      await expect(
        runCreateArrangementMidiClip(bridge, bass, start, length),
        label,
      ).rejects.toSatisfy((e: unknown) => isBridgeErrorOfCode(e, 'BAD_INPUT'));
    }
    expect(bridge.transactionCount).toBe(before);
    expect(arrangementCount(bridge, bass)).toBe(2);
  });

  it('allows a clip that only touches an existing one, or sits in a gap', async () => {
    const { bridge, bass } = await fixture();
    // 8..12 touches 0..8 at 8 and ends before 16; 12..16 touches 16..20 at 16.
    await runCreateArrangementMidiClip(bridge, bass, 8, 4);
    await runCreateArrangementMidiClip(bridge, bass, 12, 4);
    await runCreateArrangementMidiClip(bridge, bass, 20, 4);
    expect(arrangementCount(bridge, bass)).toBe(5);
  });

  it('can create into a range after live_clear_arrangement_range cleared it', async () => {
    const { bridge, bass } = await fixture();
    await expect(runCreateArrangementMidiClip(bridge, bass, 0, 8)).rejects.toBeDefined();
    await runClearArrangementRange(bridge, bass, 0, 8);
    const clip = await runCreateArrangementMidiClip(bridge, bass, 0, 8);
    expect([clip.startTime, clip.endTime]).toEqual([0, 8]);
  });

  it('names the overlapped spans and does not count Session clips as overlap', async () => {
    const { bridge, bass } = await fixture();
    await expect(runCreateArrangementMidiClip(bridge, bass, 2, 2)).rejects.toThrow(/0\.\.8/);
    // The seeded Session clip has no Arrangement position, so it never blocks a create.
    const keys = track(bridge, 'Drums');
    await expect(runCreateArrangementMidiClip(bridge, keys, 100, 4)).resolves.toBeDefined();
  });
});

describe('runClearArrangementRange', () => {
  it('reports the Arrangement clips left on the track, not the whole clip list', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = track(bridge, 'Bass'); // a session clip plus an empty slot, one arrangement clip at 0..8
    await bridge.createArrangementMidiClip(bass, 16, 4);
    await bridge.createArrangementMidiClip(bass, 24, 4);
    expect(bridge.listClips(bass).length).toBe(5); // 2 session slots + 3 arrangement
    const result = await runClearArrangementRange(bridge, bass, 16, 28);
    // Mutation guard: counting listClips().length (5) or session entries would give 2 or 5.
    expect(result.remainingClips).toBe(1);
    expect(result.remainingClips).toBe(arrangementCount(bridge, bass));
    expect(result).toMatchObject({ trackId: bass, startBeat: 16, endBeat: 28 });
  });

  it('counts both halves of a clip that spans the range (a split, proven in Live 12.4.25)', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = track(bridge, 'Bass');
    await runClearArrangementRange(bridge, bass, 0, 8);
    await bridge.createArrangementMidiClip(bass, 0, 16);
    const result = await runClearArrangementRange(bridge, bass, 4, 8);
    expect(result.remainingClips).toBe(2);
  });

  it('counts after the write, not before it', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = track(bridge, 'Bass');
    const result = await runClearArrangementRange(bridge, bass, 0, 8);
    // The seeded clip fills 0..8 exactly. Counting before the clear would say 1.
    expect(result.remainingClips).toBe(0);
  });

  it('passes a reversed or empty range through to the bridge, which rejects it with no undo step', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = track(bridge, 'Bass');
    for (const [start, end] of [
      [8, 8],
      [8, 4],
      [0, Number.NaN],
      [Number.NaN, 4],
    ] as const) {
      await expect(runClearArrangementRange(bridge, bass, start, end)).rejects.toSatisfy(
        (e: unknown) => isBridgeErrorOfCode(e, 'BAD_INPUT'),
      );
    }
    expect(bridge.transactionCount).toBe(0);
    expect(arrangementCount(bridge, bass)).toBe(1);
  });

  it('is one undo step and works on an audio track too', async () => {
    const bridge = FakeLiveBridge.seeded();
    const vocals = track(bridge, 'Vocals');
    const result = await runClearArrangementRange(bridge, vocals, 0, 8);
    expect(result.remainingClips).toBe(0);
    expect(bridge.transactionCount).toBe(1);
  });

  it('is stale for a deleted track', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = track(bridge, 'Bass');
    await bridge.deleteTrack(bass);
    await expect(runClearArrangementRange(bridge, bass, 0, 4)).rejects.toSatisfy((e: unknown) =>
      isBridgeErrorOfCode(e, 'STALE_REFERENCE'),
    );
  });
});

describe('runDeleteClip', () => {
  it('names the slot a deleted Session clip leaves empty, and the slot reports empty', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = track(bridge, 'Bass');
    const session = bridge.listClips(bass).find((c) => c.location === 'session')!;
    const result = await runDeleteClip(bridge, session.id as never);
    // Mutation guard: reading the slot after the delete would throw STALE_REFERENCE, and
    // dropping the slot would leave the field undefined.
    expect(result.slotId).toBe(session.slotId);
    expect(result.deletedClipId).toBe(session.id);
    const after = bridge.listClips(bass).find((c) => c.location === 'session')!;
    expect(after.kind).toBe('empty');
    expect(after.id).toBe(session.slotId);
    expect(() => bridge.getNotes(session.id as never)).toThrow();
  });

  it('reports no slot for an Arrangement clip and removes it', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = track(bridge, 'Bass');
    const arrangement = bridge.listClips(bass).find((c) => c.location === 'arrangement')!;
    const result = await runDeleteClip(bridge, arrangement.id);
    expect(result).toEqual({ deletedClipId: arrangement.id });
    expect('slotId' in result).toBe(false);
    expect(arrangementCount(bridge, bass)).toBe(0);
    expect(() => bridge.getClip(arrangement.id as never)).toThrow(/no longer exists/);
  });

  it('is one undo step, and a stale or wrong-kind id writes nothing', async () => {
    const bridge = FakeLiveBridge.seeded();
    const bass = track(bridge, 'Bass');
    const arrangement = bridge.listClips(bass).find((c) => c.location === 'arrangement')!;
    await runDeleteClip(bridge, arrangement.id);
    expect(bridge.transactionCount).toBe(1);
    await expect(runDeleteClip(bridge, arrangement.id as never)).rejects.toSatisfy((e: unknown) =>
      isBridgeErrorOfCode(e, 'STALE_REFERENCE'),
    );
    const empty = bridge.listClips(track(bridge, 'Drums')).find((c) => c.kind === 'empty')!;
    await expect(runDeleteClip(bridge, empty.id as never)).rejects.toSatisfy((e: unknown) =>
      isBridgeErrorOfCode(e, 'WRONG_TYPE'),
    );
    expect(bridge.transactionCount).toBe(1);
  });
});

describe('FakeLiveBridge.getClip (contract)', () => {
  it('returns exactly what listClips reports for the same clip, Session and Arrangement', () => {
    const bridge = FakeLiveBridge.seeded();
    for (const t of bridge.listTracks()) {
      for (const entry of bridge.listClips(t.id)) {
        if (entry.kind === 'empty') continue;
        expect(bridge.getClip(entry.id)).toEqual(entry);
      }
    }
  });
});
