/** live_session_to_song, live_clean_up_set and live_gain_stage over the MCP wire. */

import { afterEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  resultText,
  type Connected,
} from './harness.js';

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

async function open(live: FakeLiveBridge) {
  conn = await connect(live);
  const { client } = conn;
  return async (name: string, args: Record<string, unknown> = {}) => {
    const res = await callTool(client, name, args);
    assertNoForbiddenShapes(res);
    return res;
  };
}
const trackNamed = (live: FakeLiveBridge, name: string) =>
  live.listTracks().find((track) => track.name === name)!.id;
const arrangement = (live: FakeLiveBridge, name: string) =>
  live
    .listClips(trackNamed(live, name))
    .flatMap((clip) => (clip.location === 'arrangement' ? [clip] : []));

describe('live_session_to_song', () => {
  const sectionsOf = (live: FakeLiveBridge) => {
    const [intro, verse] = live.listScenes();
    return [
      { name: 'Intro', sceneId: intro!.id, bars: 1 },
      { name: 'Verse', sceneId: verse!.id, bars: 2 },
    ];
  };

  it('dryRun reports the plan and writes nothing', async () => {
    const live = FakeLiveBridge.seededSession();
    const call = await open(live);
    const res = await call('live_session_to_song', { sections: sectionsOf(live), dryRun: true });
    expect(res.structuredContent).toMatchObject({
      written: false,
      clipCount: 5,
      clearedToBeat: 12,
      overwrites: [],
      sections: [
        { name: 'Intro', startBeat: 0, lengthBeats: 4, timeSignature: '4/4' },
        { name: 'Verse', startBeat: 4, lengthBeats: 8, timeSignature: '4/4' },
      ],
    });
    expect(live.transactionCount).toBe(0);
    expect(live.listCuePoints()).toEqual([]);
  });

  it('builds, then refuses to replace the result without replaceExisting', async () => {
    const live = FakeLiveBridge.seededSession();
    const call = await open(live);
    const sections = sectionsOf(live);
    const built = await call('live_session_to_song', { sections });
    expect(built.structuredContent).toMatchObject({ written: true, clipCount: 5 });
    expect(arrangement(live, 'Keys').map((clip) => clip.startTime)).toEqual([0, 4, 8]);
    expect(live.listCuePoints().map((cue) => [cue.time, cue.name])).toEqual([
      [0, 'Intro'],
      [4, 'Verse'],
    ]);

    const steps = live.transactionCount;
    const refused = await call('live_session_to_song', { sections });
    expect(resultCode(refused)).toBe('BAD_INPUT');
    expect(resultText(refused)).toContain('"Keys" (3)');
    expect(live.transactionCount).toBe(steps);
    expect(arrangement(live, 'Keys')).toHaveLength(3);

    const plan = await call('live_session_to_song', { sections, dryRun: true });
    expect(plan.structuredContent).toMatchObject({
      cuePointsInTheWay: [
        { beat: 0, name: 'Intro' },
        { beat: 4, name: 'Verse' },
      ],
    });
  });

  it('rebuilds with replaceExisting, on the cue points that are already there', async () => {
    const live = FakeLiveBridge.seededSession();
    const call = await open(live);
    const sections = sectionsOf(live);
    await call('live_session_to_song', { sections });
    const again = await call('live_session_to_song', { sections, replaceExisting: true });
    expect(again.structuredContent).toMatchObject({ written: true, clipCount: 5 });
    expect(live.listCuePoints()).toHaveLength(2);
  });

  it('refuses to rename a cue point without replaceExisting', async () => {
    const live = FakeLiveBridge.seededSession();
    await live.createCuePoint(4, 'Mine');
    const call = await open(live);
    const steps = live.transactionCount;
    const refused = await call('live_session_to_song', { sections: sectionsOf(live) });
    expect(resultCode(refused)).toBe('BAD_INPUT');
    expect(resultText(refused)).toContain('"Mine" at beat 4');
    expect(live.transactionCount).toBe(steps);
  });

  it('uses the given time signature for scenes without one', async () => {
    const live = FakeLiveBridge.seededSession();
    const call = await open(live);
    const res = await call('live_session_to_song', {
      sections: sectionsOf(live).slice(0, 1),
      timeSignature: { numerator: 6, denominator: 8 },
      dryRun: true,
    });
    expect(res.structuredContent).toMatchObject({ sections: [{ lengthBeats: 3 }] });
  });

  it('refuses a plan with too many clips before writing', async () => {
    const live = FakeLiveBridge.seededSession();
    const call = await open(live);
    const res = await call('live_session_to_song', {
      sections: [{ name: 'Long', sceneId: live.listScenes()[1]!.id, bars: 1000 }],
    });
    expect(resultCode(res)).toBe('BAD_INPUT');
    expect(live.transactionCount).toBe(0);
  });
});

describe('live_clean_up_set', () => {
  type Row = { issueId: string; kind: string; targetKind: string; fix: string | null };
  const list = async (call: Awaited<ReturnType<typeof open>>) =>
    (await call('live_clean_up_set')).structuredContent!.issues as Row[];

  it('lists issues without writing', async () => {
    const live = FakeLiveBridge.seededMessySet();
    const issues = await list(await open(live));
    expect(issues.map((issue) => [issue.kind, issue.targetKind, issue.fix])).toEqual([
      ['loopOverrun', 'clip', null],
      ['placeholderName', 'track', 'rename'],
      ['placeholderName', 'clip', 'rename'],
      ['emptyTrack', 'track', 'delete the track'],
    ]);
    expect(live.transactionCount).toBe(0);
  });

  it('applies only the chosen fixes, with the given name', async () => {
    const live = FakeLiveBridge.seededMessySet();
    const call = await open(live);
    const issues = await list(call);
    const res = await call('live_clean_up_set', {
      fixes: [{ issueId: issues[1]!.issueId, name: 'Lead' }, { issueId: issues[3]!.issueId }],
    });
    expect(res.structuredContent).toMatchObject({
      applied: 2,
      renamedCount: 1,
      deletedTrackCount: 1,
      issueCount: 2,
    });
    expect(live.listTracks().map((track) => track.name)).toEqual(['Bass', 'Lead']);
  });

  it('writes nothing when one chosen issue is gone or cannot be fixed', async () => {
    const live = FakeLiveBridge.seededMessySet();
    const call = await open(live);
    const issues = await list(call);
    const unfixable = await call('live_clean_up_set', {
      fixes: [{ issueId: issues[1]!.issueId }, { issueId: issues[0]!.issueId }],
    });
    expect(resultCode(unfixable)).toBe('BAD_INPUT');
    await live.setTrackProps(trackNamed(live, '1-MIDI'), { name: 'Pads' });
    const gone = await call('live_clean_up_set', {
      fixes: [{ issueId: issues[3]!.issueId }, { issueId: issues[1]!.issueId }],
    });
    expect(resultCode(gone)).toBe('BAD_INPUT');
    expect(live.listTracks().map((track) => track.name)).toEqual(['Bass', 'Pads', 'Empty']);
  });

  it('does not call a group track or a track with take lane clips empty', async () => {
    const live = FakeLiveBridge.seededMessySet();
    const call = await open(live);
    const empty = trackNamed(live, 'Empty');
    live.setTrackGroup(trackNamed(live, 'Bass'), empty);
    expect((await list(call)).some((issue) => issue.kind === 'emptyTrack')).toBe(false);
    live.setTrackGroup(trackNamed(live, 'Bass'), null);
    expect((await list(call)).some((issue) => issue.kind === 'emptyTrack')).toBe(true);

    const comp = await live.createTrack('midi');
    const lane = await live.createTakeLane(comp.id);
    const isListed = async () =>
      (await list(call)).some((issue) => issue.issueId === `emptyTrack:${comp.id}`);
    expect(await isListed()).toBe(true);
    await live.createTakeLaneMidiClip(lane.id, 0, 4);
    expect(await isListed()).toBe(false);
  });
});

describe('live_gain_stage', () => {
  const tone = (amplitude: number) => ({
    channels: [new Float32Array(4800).fill(amplitude)],
    sampleRate: 48000,
  });

  it('sets the fader from the measured level and lands there again on a second run', async () => {
    const live = FakeLiveBridge.seededAudioTrack();
    const call = await open(live);
    const id = trackNamed(live, 'Gtr');
    live.setRenderAudio(id, tone(0.25)); // -12.04 dBFS
    const plan = await call('live_gain_stage', { trackIds: [id], dryRun: true });
    expect(plan.structuredContent).toMatchObject({
      written: false,
      tracks: [{ rmsDb: -12.04, oldFaderDb: -10, newFaderDb: -5.96, clamped: false }],
    });
    expect(live.transactionCount).toBe(0);

    await call('live_gain_stage', { trackIds: [id] });
    expect(live.transactionCount).toBe(1);
    const value = (await live.getTrackMixer(id)).volume.value;
    expect(value).toBeCloseTo((-5.96 + 34) / 40, 3);
    await call('live_gain_stage', { trackIds: [id] });
    expect((await live.getTrackMixer(id)).volume.value).toBe(value);
    expect(live.deletedRenderPaths).toHaveLength(3);
  });

  it('reports a fader that hits its top and skips silence', async () => {
    const live = FakeLiveBridge.seededAudioTrack();
    const call = await open(live);
    const id = trackNamed(live, 'Gtr');
    live.setRenderAudio(id, tone(0.01)); // -40 dBFS
    const quiet = await call('live_gain_stage', { trackIds: [id], dryRun: true });
    expect(quiet.structuredContent).toMatchObject({ tracks: [{ newFaderDb: 6, clamped: true }] });
    live.setRenderAudio(id, tone(0));
    const silent = await call('live_gain_stage', { trackIds: [id] });
    expect(silent.structuredContent).toMatchObject({
      written: false,
      tracks: [],
      skipped: [{ reason: 'silent' }],
    });
    expect(live.transactionCount).toBe(0);
  });

  it('skips a track without Arrangement clips and refuses a MIDI track before rendering', async () => {
    const live = FakeLiveBridge.seededSession();
    const call = await open(live);
    const drums = trackNamed(live, 'Drums');
    const res = await call('live_gain_stage', { trackIds: [drums] });
    expect(res.structuredContent).toMatchObject({ skipped: [{ reason: 'no Arrangement clips' }] });
    const refused = await call('live_gain_stage', { trackIds: [drums, trackNamed(live, 'Keys')] });
    expect(resultCode(refused)).toBe('BAD_INPUT');
    expect(live.deletedRenderPaths).toEqual([]);
  });

  it('changes no fader when the dialog is cancelled', async () => {
    const live = FakeLiveBridge.seededAudioTrack();
    const call = await open(live);
    live.cancelProgressAfterUpdates(1);
    const res = await call('live_gain_stage', { trackIds: [trackNamed(live, 'Gtr')] });
    expect(resultCode(res)).toBe('SDK_REJECTED');
    expect(live.transactionCount).toBe(0);
  });
});
