/** The thirteen song-structure tools over the MCP wire, with undo counts and state checks. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  CuePointReference,
  DeviceReference,
  SceneReference,
  TrackReference,
} from '@othmanadi/loophole-core';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  type Connected,
} from './harness.js';

describe('song structure tools over MCP', () => {
  let live: FakeLiveBridge;
  let conn: Connected;
  let drums: TrackReference;
  let vocals: TrackReference;

  beforeEach(async () => {
    live = FakeLiveBridge.seededSession();
    conn = await connect(live);
    drums = live.listTracks().find((t) => t.name === 'Drums')!.id;
    vocals = live.listTracks()[0]!.id;
    expect(live.transactionCount).toBe(0);
  });
  afterEach(async () => {
    await conn.close();
  });

  it('live_duplicate_track reports the copy and its index in one undo step', async () => {
    const res = await callTool(conn.client, 'live_duplicate_track', { trackId: vocals });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ name: 'Keys', type: 'midi', index: 1 });
    expect(res.structuredContent?.trackId).not.toBe(vocals);
    expect(live.listTracks().map((t) => t.name)).toEqual(['Keys', 'Keys', 'Drums']);
    expect(live.transactionCount).toBe(1);
    assertNoForbiddenShapes(res);
  });

  it('live_delete_track removes the track, stales its clips, and is one undo step', async () => {
    const clip = live.listClips(drums).find((c) => c.kind !== 'empty')!;
    const res = await callTool(conn.client, 'live_delete_track', { trackId: drums });
    expect(res.structuredContent).toEqual({ deletedTrackId: drums });
    expect(live.listTracks().map((t) => t.name)).toEqual(['Keys']);
    expect(live.transactionCount).toBe(1);
    const stale = await callTool(conn.client, 'live_get_clip', { clipId: clip.id });
    expect(resultCode(stale)).toBe('STALE_REFERENCE');
    const again = await callTool(conn.client, 'live_delete_track', { trackId: drums });
    expect(resultCode(again)).toBe('STALE_REFERENCE');
    expect(live.transactionCount).toBe(1);
  });

  it('live_create_track now reports the index it landed at, after a selected track', async () => {
    live.selectTrack(vocals);
    const res = await callTool(conn.client, 'live_create_track', { kind: 'audio' });
    expect(res.structuredContent).toMatchObject({ kind: 'audio', index: 1 });
    expect(live.listTracks()[1]?.id).toBe(res.structuredContent?.id);
  });

  it('live_list_scenes returns every scene with index, name, tempo and signature', async () => {
    const res = await callTool(conn.client, 'live_list_scenes', {});
    const scenes = res.structuredContent?.scenes as Record<string, unknown>[];
    expect(scenes.map((s) => [s.index, s.name])).toEqual([
      [0, 'Intro'],
      [1, 'Verse'],
      [2, 'Chorus'],
    ]);
    expect(scenes[0]).toMatchObject({
      tempo: null,
      signatureNumerator: 4,
      signatureDenominator: 4,
    });
    expect(String(scenes[0]?.sceneId)).toMatch(/^lhref_scn_/);
    expect(live.transactionCount).toBe(0);
    assertNoForbiddenShapes(res);
  });

  it('live_create_scene inserts at an index, defaults to the end, and rejects one past the end', async () => {
    const at = await callTool(conn.client, 'live_create_scene', { index: 1 });
    expect(at.structuredContent).toMatchObject({ index: 1, name: '' });
    expect(live.transactionCount).toBe(1);
    const end = await callTool(conn.client, 'live_create_scene', {});
    expect(end.structuredContent).toMatchObject({ index: 4 });
    expect(live.listScenes()).toHaveLength(5);
    const bad = await callTool(conn.client, 'live_create_scene', { index: 9 });
    expect(resultCode(bad)).toBe('BAD_INPUT');
    expect(live.transactionCount).toBe(2);
    assertNoForbiddenShapes(at);
  });

  it('live_duplicate_scene, live_rename_scene and live_delete_scene each commit one undo step', async () => {
    const verse = live.listScenes()[1]!.id;
    const dup = await callTool(conn.client, 'live_duplicate_scene', { sceneId: verse });
    expect(dup.structuredContent).toMatchObject({ index: 2, name: 'Verse' });
    expect(live.transactionCount).toBe(1);
    const copy = dup.structuredContent?.sceneId as SceneReference;
    const renamed = await callTool(conn.client, 'live_rename_scene', {
      sceneId: copy,
      name: 'Verse 2',
    });
    expect(renamed.structuredContent).toEqual({ sceneId: copy, name: 'Verse 2' });
    expect(live.transactionCount).toBe(2);
    const deleted = await callTool(conn.client, 'live_delete_scene', { sceneId: copy });
    expect(deleted.structuredContent).toEqual({ deletedSceneId: copy });
    expect(live.transactionCount).toBe(3);
    expect(live.listScenes().map((s) => s.name)).toEqual(['Intro', 'Verse', 'Chorus']);
    const stale = await callTool(conn.client, 'live_rename_scene', { sceneId: copy, name: 'x' });
    expect(resultCode(stale)).toBe('STALE_REFERENCE');
  });

  it('live_delete_scene stales the clips in the scene and refuses the last scene', async () => {
    const keys = live
      .listClips(vocals)
      .find((c) => c.kind !== 'empty' && c.name === 'Chorus Keys')!;
    const scenes = live.listScenes();
    const res = await callTool(conn.client, 'live_delete_scene', { sceneId: scenes[2]!.id });
    expect(res.isError).toBeFalsy();
    const stale = await callTool(conn.client, 'live_get_clip', { clipId: keys.id });
    expect(resultCode(stale)).toBe('STALE_REFERENCE');
    await callTool(conn.client, 'live_delete_scene', { sceneId: scenes[1]!.id });
    const last = await callTool(conn.client, 'live_delete_scene', { sceneId: scenes[0]!.id });
    expect(resultCode(last)).toBe('SDK_REJECTED');
    expect(live.listScenes()).toHaveLength(1);
  });

  it('cue points: create unnamed is one step, named is two, then list, rename and delete', async () => {
    const plain = await callTool(conn.client, 'live_create_cue_point', { beat: 32 });
    expect(plain.structuredContent).toMatchObject({ beat: 32, name: '' });
    expect(live.transactionCount).toBe(1);
    const named = await callTool(conn.client, 'live_create_cue_point', { beat: 8, name: 'Intro' });
    expect(named.structuredContent).toMatchObject({ beat: 8, name: 'Intro' });
    // Create, then rename: two undo steps, as the tool description says.
    expect(live.transactionCount).toBe(3);

    const list = await callTool(conn.client, 'live_list_cue_points', {});
    const cues = list.structuredContent?.cuePoints as { beat: number; name: string }[];
    expect(cues.map((c) => [c.beat, c.name])).toEqual([
      [8, 'Intro'],
      [32, ''],
    ]);
    expect(live.transactionCount).toBe(3);

    const id = plain.structuredContent?.cuePointId as CuePointReference;
    const renamed = await callTool(conn.client, 'live_rename_cue_point', {
      cuePointId: id,
      name: 'Outro',
    });
    expect(renamed.structuredContent).toMatchObject({ cuePointId: id, beat: 32, name: 'Outro' });
    expect(live.transactionCount).toBe(4);

    const deleted = await callTool(conn.client, 'live_delete_cue_point', { cuePointId: id });
    expect(deleted.structuredContent).toEqual({ deletedCuePointId: id });
    expect(live.transactionCount).toBe(5);
    expect(live.listCuePoints().map((c) => c.name)).toEqual(['Intro']);
    const stale = await callTool(conn.client, 'live_delete_cue_point', { cuePointId: id });
    expect(resultCode(stale)).toBe('STALE_REFERENCE');
    assertNoForbiddenShapes(list);
  });

  it('live_duplicate_device and live_delete_device work on a device inside one track chain', async () => {
    const ins = await callTool(conn.client, 'live_insert_device', {
      trackId: vocals,
      deviceName: 'Delay',
      index: 0,
    });
    const device = (ins.structuredContent?.device as { id: DeviceReference }).id;
    const dup = await callTool(conn.client, 'live_duplicate_device', { deviceId: device });
    expect(dup.structuredContent).toMatchObject({
      name: 'Delay',
      type: 'device',
      parameterCount: 1,
    });
    expect(live.transactionCount).toBe(2);
    const copy = dup.structuredContent?.deviceId as DeviceReference;
    expect(live.listDevices(vocals).map((d) => d.id)).toEqual([device, copy]);
    const del = await callTool(conn.client, 'live_delete_device', { deviceId: device });
    expect(del.structuredContent).toEqual({ deletedDeviceId: device });
    expect(live.listDevices(vocals).map((d) => d.id)).toEqual([copy]);
    expect(live.transactionCount).toBe(3);
    const stale = await callTool(conn.client, 'live_delete_device', { deviceId: device });
    expect(resultCode(stale)).toBe('STALE_REFERENCE');
    assertNoForbiddenShapes(dup);
  });
});
