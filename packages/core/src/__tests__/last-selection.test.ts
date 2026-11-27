/** The "Send to Loophole" selection: store, resolve, stale detection. Uses the fake bridge. */

import { describe, expect, it } from 'vitest';

import { isPlayableClip } from '../dtos.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import { EMPTY_SELECTION_MESSAGE, resolveLastSelection } from '../handlers/last-selection.js';
import type { ClipId, ClipSlotId, SceneId, TrackId } from '../ids.js';
import { makeSessionReference } from '../references.js';
import { SelectionStore } from '../selection-store.js';

function bridgeWithClock(clock: { now: number }): FakeLiveBridge {
  return new FakeLiveBridge(undefined, { selectionClock: () => clock.now });
}

function trackNamed(bridge: FakeLiveBridge, name: string): TrackId {
  const track = bridge.listTracks().find((candidate) => candidate.name === name);
  if (track === undefined) throw new Error(`Missing fixture track ${name}`);
  return track.id;
}

function slotsOf(
  bridge: FakeLiveBridge,
  track: TrackId,
): { slot: ClipSlotId; clip: ClipId | null }[] {
  return bridge
    .listClips(track)
    .flatMap((entry) =>
      entry.slotId === undefined
        ? []
        : [{ slot: entry.slotId, clip: isPlayableClip(entry) ? entry.id : null }],
    );
}

describe('SelectionStore', () => {
  it('starts empty and numbers each record 1, 2, 3 with the click time', () => {
    let now = 1000;
    const store = new SelectionStore(() => now);
    expect(store.peek()).toBeNull();
    const track = makeSessionReference('track', 'aaaaaaaaaaaaaaaaaaaa');
    expect(store.record({ kind: 'track', menuScope: 'AudioTrack', trackId: track })).toMatchObject({
      sequence: 1,
      sentAtMs: 1000,
    });
    now = 2000;
    store.record({ kind: 'track', menuScope: 'MidiTrack', trackId: track });
    const third = store.record({ kind: 'track', menuScope: 'MidiTrack', trackId: track });
    expect(third.sequence).toBe(3);
    expect(store.peek()).toBe(third);
  });
});

describe('resolveLastSelection', () => {
  it('returns a clear non-error empty result when nothing was ever sent', async () => {
    const bridge = FakeLiveBridge.seeded();
    expect(bridge.peekSelection()).toBeNull();
    expect(await resolveLastSelection(bridge, bridge.peekSelection())).toEqual({
      sent: false,
      message: EMPTY_SELECTION_MESSAGE,
    });
    expect(EMPTY_SELECTION_MESSAGE).toContain('Send to Loophole');
  });

  it('resolves an Arrangement selection to beats, track names and kinds, with its age', async () => {
    const clock = { now: 10_000 };
    const bridge = bridgeWithClock(clock);
    const vocals = trackNamed(bridge, 'Vocals');
    const bass = trackNamed(bridge, 'Bass');
    bridge.recordSelection({
      kind: 'arrangement',
      menuScope: 'MidiTrack.ArrangementSelection',
      startBeat: 8,
      endBeat: 24,
      lanes: [{ trackId: vocals }, { trackId: bass, takeLane: { index: 1, name: 'Take 2' } }],
      unmappedLanes: 1,
    });
    clock.now = 17_400;
    const result = await resolveLastSelection(bridge, bridge.peekSelection(), clock.now);
    expect(result).toMatchObject({
      sent: true,
      kind: 'arrangement',
      menuScope: 'MidiTrack.ArrangementSelection',
      sequence: 1,
      sentAt: new Date(10_000).toISOString(),
      ageSeconds: 7.4,
      stale: false,
      staleReasons: [],
      arrangement: { startBeat: 8, endBeat: 24, lengthBeats: 16, unmappedLanes: 1 },
    });
    if (!result.sent) throw new Error('unreachable');
    expect(result.arrangement?.tracks).toEqual([
      { trackId: vocals, name: 'Vocals', kind: 'audio', stale: false },
      {
        trackId: bass,
        name: 'Bass',
        kind: 'midi',
        takeLane: { index: 1, name: 'Take 2' },
        stale: false,
      },
    ]);
  });

  it('resolves clip slots to track, scene index and the clip (null when empty)', async () => {
    const bridge = FakeLiveBridge.seededSession();
    const track = bridge.listTracks()[0]!;
    const withClip = slotsOf(bridge, track.id).find((entry) => entry.clip !== null)!;
    const emptyOwner = bridge
      .listTracks()
      .find((candidate) => slotsOf(bridge, candidate.id).some((entry) => entry.clip === null));
    expect(emptyOwner).toBeDefined();
    const empty = slotsOf(bridge, emptyOwner!.id).find((entry) => entry.clip === null);
    bridge.recordSelection({
      kind: 'clip-slots',
      menuScope: 'ClipSlotSelection',
      slotIds: [withClip.slot, empty!.slot],
      unmappedSlots: 0,
    });
    const result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) throw new Error('unreachable');
    expect(result.kind).toBe('clip-slots');
    expect(result.stale).toBe(false);
    const [first, second] = result.clipSlots!.slots;
    expect(first).toMatchObject({
      slotId: withClip.slot,
      trackId: track.id,
      track: track.name,
      stale: false,
    });
    expect(first!.sceneIndex).toBeTypeOf('number');
    expect(first!.clip?.clipId).toBe(withClip.clip);
    expect(second!.clip).toBeNull();
    expect(second!.stale).toBe(false);
  });

  it('resolves a track, a clip and a scene', async () => {
    const bridge = FakeLiveBridge.seededSession();
    const track = bridge.listTracks()[0]!;
    const clipId = slotsOf(bridge, track.id).find((entry) => entry.clip !== null)!.clip!;
    const scene = bridge.listScenes()[1]!;

    bridge.recordSelection({ kind: 'track', menuScope: 'AudioTrack', trackId: track.id });
    let result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) throw new Error('unreachable');
    expect(result.track).toMatchObject({ trackId: track.id, name: track.name, stale: false });

    bridge.recordSelection({ kind: 'clip', menuScope: 'MidiClip', clipId });
    result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) throw new Error('unreachable');
    expect(result.sequence).toBe(2);
    expect(result.clip).toMatchObject({ clipId, location: 'session', stale: false });
    expect(result.clip?.name).toBeTypeOf('string');

    bridge.recordSelection({ kind: 'scene', menuScope: 'Scene', sceneId: scene.id });
    result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) throw new Error('unreachable');
    expect(result.sequence).toBe(3);
    expect(result.scene).toEqual({ sceneId: scene.id, name: scene.name, index: 1, stale: false });
  });

  it('a newer send replaces the older one and the sequence only goes up', async () => {
    const bridge = FakeLiveBridge.seeded();
    const vocals = trackNamed(bridge, 'Vocals');
    const bass = trackNamed(bridge, 'Bass');
    bridge.recordSelection({ kind: 'track', menuScope: 'AudioTrack', trackId: vocals });
    bridge.recordSelection({ kind: 'track', menuScope: 'MidiTrack', trackId: bass });
    const result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) throw new Error('unreachable');
    expect(result.sequence).toBe(2);
    expect(result.track?.name).toBe('Bass');
  });

  it('marks the selection stale, with a reason, when a track is deleted after the send', async () => {
    const bridge = FakeLiveBridge.seeded();
    const vocals = trackNamed(bridge, 'Vocals');
    const bass = trackNamed(bridge, 'Bass');
    bridge.recordSelection({
      kind: 'arrangement',
      menuScope: 'AudioTrack.ArrangementSelection',
      startBeat: 0,
      endBeat: 4,
      lanes: [{ trackId: vocals }, { trackId: bass }],
      unmappedLanes: 0,
    });
    await bridge.deleteTrack(bass);
    const result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) throw new Error('unreachable');
    expect(result.stale).toBe(true);
    expect(result.staleReasons).toEqual([`Track ${bass} no longer exists.`]);
    expect(result.arrangement?.tracks).toEqual([
      { trackId: vocals, name: 'Vocals', kind: 'audio', stale: false },
      { trackId: bass, name: null, kind: null, stale: true },
    ]);
  });

  it('marks a clip slot, a clip and a scene stale when they no longer resolve', async () => {
    const bridge = FakeLiveBridge.seededSession();
    const track = bridge.listTracks()[0]!;
    const { slot, clip } = slotsOf(bridge, track.id).find((entry) => entry.clip !== null)!;
    const scene = bridge.listScenes()[1]!;
    const ghostScene = makeSessionReference('scene', 'ghostsceneref000001') as SceneId;

    bridge.recordSelection({
      kind: 'clip-slots',
      menuScope: 'ClipSlot',
      slotIds: [slot],
      unmappedSlots: 0,
    });
    await bridge.deleteTrack(track.id);
    let result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) throw new Error('unreachable');
    expect(result.stale).toBe(true);
    expect(result.clipSlots?.slots[0]).toMatchObject({ slotId: slot, track: null, stale: true });

    bridge.recordSelection({ kind: 'clip', menuScope: 'AudioClip', clipId: clip! });
    result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) throw new Error('unreachable');
    expect(result.stale).toBe(true);
    expect(result.clip).toMatchObject({ clipId: clip, name: null, stale: true });

    await bridge.deleteScene(scene.id);
    bridge.recordSelection({ kind: 'scene', menuScope: 'Scene', sceneId: scene.id });
    result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) throw new Error('unreachable');
    expect(result.stale).toBe(true);
    expect(result.scene).toMatchObject({ name: null, index: null, stale: true });

    bridge.recordSelection({ kind: 'scene', menuScope: 'Scene', sceneId: ghostScene });
    result = await resolveLastSelection(bridge, bridge.peekSelection());
    if (!result.sent) throw new Error('unreachable');
    expect(result.staleReasons[0]).toContain('no longer exists');
  });

  it('records and reads without a single undo step', async () => {
    const bridge = FakeLiveBridge.seeded();
    const before = bridge.transactionCount;
    bridge.recordSelection({
      kind: 'track',
      menuScope: 'AudioTrack',
      trackId: trackNamed(bridge, 'Vocals'),
    });
    await resolveLastSelection(bridge, bridge.peekSelection());
    expect(bridge.transactionCount).toBe(before);
  });
});
