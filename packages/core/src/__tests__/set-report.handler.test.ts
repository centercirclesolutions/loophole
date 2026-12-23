import { describe, expect, it } from 'vitest';

import { FakeLiveBridge } from '../fake-live-bridge.js';
import { readSetForJanitor } from '../handlers/set-janitor.js';
import { readSetReport } from '../handlers/set-report.js';
import { detectIssues } from '../transforms/janitor.js';

const named = (live: FakeLiveBridge, name: string) =>
  live.listTrackDetails().find((track) => track.name === name)!.id;

describe('readSetReport', () => {
  it('lists every track in order with its clips and devices, and writes nothing', () => {
    const live = FakeLiveBridge.seeded();
    const report = readSetReport(live);
    expect(report.tracks.map(({ detail }) => detail.id)).toEqual(
      live.listTrackDetails().map(({ id }) => id),
    );
    const [drums, bass, vocals] = report.tracks;
    expect(drums).toMatchObject({ sessionClipCount: 1, deviceNames: ['Drum Rack'] });
    expect(drums!.nestedDeviceCount).toBeGreaterThan(0);
    expect(bass).toMatchObject({ sessionClipCount: 1, arrangementClipCount: 1 });
    expect(vocals).toMatchObject({ sessionClipCount: 0, deviceNames: ['EQ Eight', 'Compressor'] });
    expect(report.arrangementEndBeat).toBe(8);
    expect(live.transactionCount).toBe(0);
  });

  it('finds the same issues as Clean Up Set', () => {
    for (const live of [FakeLiveBridge.seededMessySet(), FakeLiveBridge.seeded()]) {
      expect(readSetReport(live).issues).toEqual(detectIssues(readSetForJanitor(live)));
    }
    expect(readSetReport(FakeLiveBridge.seededMessySet()).issues.length).toBeGreaterThan(0);
  });

  it('reports the group of a track and does not call the group empty', () => {
    const live = FakeLiveBridge.seededMessySet();
    live.setTrackGroup(named(live, 'Bass'), named(live, 'Empty'));
    const report = readSetReport(live);
    expect(report.tracks[0]!.detail).toMatchObject({ groupTrackName: 'Empty' });
    expect(report.tracks[2]!.detail.isGroup).toBe(true);
    expect(report.issues.some((issue) => issue.kind === 'emptyTrack')).toBe(false);
  });

  it('finds MIDI clips without notes, in both views, and never reads notes of audio', async () => {
    const live = FakeLiveBridge.seeded();
    const slot = live.listClips(named(live, 'Drums')).find((clip) => clip.kind === 'empty')!;
    await live.createMidiClip(slot.slotId, 4);
    await live.createArrangementMidiClip(named(live, 'Drums'), 16, 4);
    const report = readSetReport(live);
    expect(report.emptyMidiClips.map((clip) => [clip.trackName, clip.location])).toEqual([
      ['Drums', 'session'],
      ['Drums', 'arrangement'],
    ]);
    expect(report.arrangementEndBeat).toBe(20);
  });

  it('counts take lane clips', async () => {
    const live = FakeLiveBridge.seeded();
    const lane = await live.createTakeLane(named(live, 'Bass'));
    await live.createTakeLaneMidiClip(lane.id, 0, 4);
    expect(readSetReport(live).tracks[1]).toMatchObject({ takeLaneClipCount: 1 });
  });

  it('finds devices showing one parameter and Simplers without a sample, also in racks', () => {
    const { bridge } = FakeLiveBridge.withRack({
      chains: [{ devices: ['Simpler', { chains: [{ devices: ['Simpler'] }] }] }],
    });
    const report = readSetReport(bridge);
    expect(report.simplersWithoutSample).toHaveLength(2);
    expect(report.simplersWithoutSample[0]).toMatchObject({ trackName: 'Drums', inRack: true });
    expect(report.tracks[0]).toMatchObject({
      deviceNames: ['Instrument Rack'],
      nestedDeviceCount: 3,
    });
    // The seeded Vocals devices each have a single parameter. The racks do too, and are left out.
    expect(report.fewParameterDevices.map((device) => [device.name, device.inRack])).toEqual([
      ['EQ Eight', false],
      ['Compressor', false],
    ]);
  });

  it('says when a rack is nested too deep to look into', () => {
    let spec: Parameters<typeof FakeLiveBridge.withRack>[0] = { chains: [{ devices: [] }] };
    for (let level = 0; level < 5; level += 1) spec = { chains: [{ devices: [spec] }] };
    expect(readSetReport(FakeLiveBridge.withRack(spec).bridge).unreadRackCount).toBe(1);
    expect(readSetReport(FakeLiveBridge.seeded()).unreadRackCount).toBe(0);
  });

  it('reads a Set with more slots than the reference store holds, and returns live track ids', async () => {
    const live = new FakeLiveBridge(undefined, { referenceCapacity: 1500 });
    for (let index = 0; index < 37; index += 1) await live.createTrack('midi');
    for (let index = 0; index < 60; index += 1) await live.createScene(-1);
    const report = readSetReport(live);
    expect(report.tracks.length).toBeGreaterThan(40);
    for (const { detail } of report.tracks) {
      expect(live.listDevices(detail.id)).toHaveLength(detail.deviceCount);
    }
  });
});
