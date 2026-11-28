/** Audio tools over the MCP wire: import, Session and Arrangement audio clips, warp. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FakeLiveBridge,
  SETTABLE_WARP_MODES,
  type ClipSlotId,
  type TrackId,
} from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  type Connected,
} from './harness.js';
import { WarpModeEnum } from '../tools/audio/shape.js';

const WAV = 'C:\\Samples\\kick.wav';
const IMPORTED = '/fake-project/Samples/Imported/kick.wav';

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

function vocals(live: FakeLiveBridge): { trackId: TrackId; slotId: ClipSlotId } {
  const track = live.listTracks().find((entry) => entry.kind === 'audio')!;
  const slot = live.listClips(track.id).find((clip) => clip.kind === 'empty')!;
  return { trackId: track.id, slotId: slot.id };
}

describe('live_create_session_audio_clip', () => {
  it('imports first by default, creates the clip from the copy and costs one undo step', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { slotId } = vocals(live);
    const res = await callTool(conn.client, 'live_create_session_audio_clip', {
      slotId,
      filePath: WAV,
      isWarped: true,
    });
    assertNoForbiddenShapes(res);
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({
      slotId,
      filePath: IMPORTED,
      importedFrom: WAV,
      lengthBeats: 4,
      warping: true,
      warpMode: 'beats',
    });
    expect(live.transactionCount).toBe(1);
  });

  it('uses the file where it is when importIntoProject is false', async () => {
    const live = FakeLiveBridge.seeded();
    const spy = vi.spyOn(live, 'importIntoProject');
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_create_session_audio_clip', {
      slotId: vocals(live).slotId,
      filePath: WAV,
      importIntoProject: false,
    });
    expect(res.structuredContent).toMatchObject({ filePath: WAV });
    expect(res.structuredContent).not.toHaveProperty('importedFrom');
    expect(spy).not.toHaveBeenCalled();
  });

  it('copies nothing when the loop settings are invalid', async () => {
    const live = FakeLiveBridge.seeded();
    const spy = vi.spyOn(live, 'importIntoProject');
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_create_session_audio_clip', {
      slotId: vocals(live).slotId,
      filePath: WAV,
      loopSettings: { looping: true, startMarker: 0, endMarker: 2, loopStart: 0, loopEnd: 1 },
    });
    expect(res.isError).toBe(true);
    expect(resultCode(res)).toBe('BAD_INPUT');
    expect(spy).not.toHaveBeenCalled();
    expect(live.transactionCount).toBe(0);
  });

  it('refuses a missing file and a relative path as BAD_INPUT without creating a clip', async () => {
    const live = FakeLiveBridge.seeded();
    live.markFileMissing('C:\\Samples\\gone.wav');
    conn = await connect(live);
    const { slotId, trackId } = vocals(live);
    const before = live.listClips(trackId).length;
    for (const filePath of ['C:\\Samples\\gone.wav', 'kick.wav', 'C:\\Samples\\kick.txt']) {
      const res = await callTool(conn.client, 'live_create_session_audio_clip', {
        slotId,
        filePath,
      });
      expect(resultCode(res), filePath).toBe('BAD_INPUT');
    }
    expect(live.listClips(trackId)).toHaveLength(before);
    expect(live.transactionCount).toBe(0);
  });

  it('a slot on a MIDI track is WRONG_TYPE', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const midi = live.listTracks().find((track) => track.kind === 'midi')!;
    const slot = live.listClips(midi.id).find((clip) => clip.kind === 'empty')!;
    const res = await callTool(conn.client, 'live_create_session_audio_clip', {
      slotId: slot.id,
      filePath: WAV,
    });
    expect(resultCode(res)).toBe('WRONG_TYPE');
  });
});

describe('live_create_arrangement_audio_clip', () => {
  it('omits lengthBeats to take the natural length and reports start and end', async () => {
    const live = FakeLiveBridge.seeded();
    live.setAudioFileLength(IMPORTED, 6);
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_create_arrangement_audio_clip', {
      trackId: vocals(live).trackId,
      startBeat: 64,
      filePath: WAV,
    });
    assertNoForbiddenShapes(res);
    expect(res.structuredContent).toMatchObject({
      startBeat: 64,
      endBeat: 70,
      filePath: IMPORTED,
      warping: false,
    });
  });

  it('an explicit length and loop settings reach the clip', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { trackId } = vocals(live);
    const res = await callTool(conn.client, 'live_create_arrangement_audio_clip', {
      trackId,
      startBeat: 0,
      lengthBeats: 8,
      filePath: WAV,
      importIntoProject: false,
      isWarped: true,
      loopSettings: { looping: true, startMarker: 0, endMarker: 2, loopStart: 0, loopEnd: 2 },
    });
    expect(res.structuredContent).toMatchObject({ endBeat: 8, warping: true, filePath: WAV });
    const clip = live.getClip(res.structuredContent!.clipId as never);
    expect(clip).toMatchObject({ looping: true, loopEnd: 2, endMarker: 2 });
  });
});

describe('live_import_audio and live_set_audio_warp', () => {
  it('imports with no undo step', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_import_audio', { filePath: WAV });
    expect(res.structuredContent).toMatchObject({ sourcePath: WAV, importedPath: IMPORTED });
    expect(live.transactionCount).toBe(0);
  });

  it('create then complex-pro warp is two undo steps, and the warp reads back', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const created = await callTool(conn.client, 'live_create_session_audio_clip', {
      slotId: vocals(live).slotId,
      filePath: WAV,
    });
    const clipId = created.structuredContent!.clipId as string;
    const res = await callTool(conn.client, 'live_set_audio_warp', {
      clipId,
      warping: true,
      warpMode: 'complex-pro',
    });
    assertNoForbiddenShapes(res);
    expect(res.structuredContent).toMatchObject({ clipId, warping: true, warpMode: 'complex-pro' });
    expect(live.transactionCount).toBe(2);
    expect(live.getClip(clipId as never)).toMatchObject({ warpMode: 'complex-pro' });
  });

  it('a MIDI clip is WRONG_TYPE', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const midi = live.listTracks().find((track) => track.kind === 'midi')!;
    const clip = live.listClips(midi.id).find((entry) => entry.kind === 'midi')!;
    const res = await callTool(conn.client, 'live_set_audio_warp', {
      clipId: clip.id,
      warping: true,
    });
    expect(resultCode(res)).toBe('WRONG_TYPE');
  });

  it('the tool enum is the core list of settable warp modes', () => {
    expect([...WarpModeEnum.options]).toEqual([...SETTABLE_WARP_MODES]);
  });
});

describe('live_load_sample', () => {
  function pad(live: FakeLiveBridge) {
    const track = live.listTracks().find((entry) => entry.name === 'Drums')!;
    const rack = live.listDevices(track.id, { includeChains: true })[0]!;
    return { trackId: track.id, chain: rack.chains![0]!, simpler: rack.chains![0]!.devices[0]! };
  }

  it('replaces the sample of an existing Simpler and the listing shows the imported copy', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { simpler, trackId } = pad(live);
    const res = await callTool(conn.client, 'live_load_sample', {
      deviceId: simpler.id,
      filePath: WAV,
    });
    assertNoForbiddenShapes(res);
    expect(res.structuredContent).toMatchObject({
      deviceId: simpler.id,
      samplePath: IMPORTED,
      inserted: false,
      importedFrom: WAV,
    });
    expect(live.transactionCount).toBe(1);
    const listed = await callTool(conn.client, 'live_list_devices', {
      trackId,
      includeChains: true,
    });
    expect(JSON.stringify(listed.structuredContent)).toContain(IMPORTED);
  });

  it('inserts a Simpler in a chain at the index and loads it, two undo steps', async () => {
    const live = FakeLiveBridge.seeded();
    // A rack chain holds one instrument (proven in Live 12.4.25b2): use a new, empty pad.
    const track = live.listTracks().find((entry) => entry.name === 'Drums')!;
    const rack = live.listDevices(track.id, { includeChains: true })[0]!;
    const empty = await live.insertChain(rack.id, rack.chains!.length);
    conn = await connect(live);
    const steps = live.transactionCount;
    const res = await callTool(conn.client, 'live_load_sample', {
      chainId: empty.id,
      index: 0,
      filePath: WAV,
      importIntoProject: false,
    });
    expect(res.structuredContent).toMatchObject({ inserted: true, samplePath: WAV });
    expect(live.transactionCount).toBe(steps + 2);
  });

  it('a second Simpler in a pad that has one comes back refused, with the reasons', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { chain } = pad(live);
    const res = await callTool(conn.client, 'live_load_sample', {
      chainId: chain.id,
      index: 1,
      filePath: WAV,
      importIntoProject: false,
    });
    expect(resultCode(res)).toBe('SDK_REJECTED');
  });

  it('a bad path changes nothing', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { chain } = pad(live);
    const res = await callTool(conn.client, 'live_load_sample', {
      chainId: chain.id,
      filePath: 'C:\\Samples\\notes.txt',
    });
    expect(resultCode(res)).toBe('BAD_INPUT');
    expect(live.transactionCount).toBe(0);
  });

  it('a rack is WRONG_TYPE as the target device', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const track = live.listTracks().find((entry) => entry.name === 'Drums')!;
    const rack = live.listDevices(track.id)[0]!;
    const res = await callTool(conn.client, 'live_load_sample', {
      deviceId: rack.id,
      filePath: WAV,
    });
    expect(resultCode(res)).toBe('WRONG_TYPE');
  });
});

describe('live_build_drum_kit', () => {
  const bass = (live: FakeLiveBridge) =>
    live.listTracks().find((track) => track.name === 'Bass')!.id;

  it('builds the rack, lists the pads with their notes and samples, and claims no undo count', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const trackId = bass(live);
    const res = await callTool(conn.client, 'live_build_drum_kit', {
      trackId,
      index: 0,
      pads: [
        { note: 38, filePath: 'C:\\Kit\\snare.wav' },
        { note: 36, filePath: 'C:\\Kit\\kick.wav' },
      ],
    });
    assertNoForbiddenShapes(res);
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as unknown as {
      rackId: string;
      pads: { note: number; chainId: string; deviceId: string }[];
    };
    expect(data.pads.map((pad) => pad.note)).toEqual([36, 38]);
    expect(JSON.stringify(res.content)).not.toMatch(/undo step/i);
    const listed = await callTool(conn.client, 'live_list_devices', {
      trackId,
      includeChains: true,
    });
    const text = JSON.stringify(listed.structuredContent);
    expect(text).toContain('/fake-project/Samples/Imported/kick.wav');
    expect(text).toContain('"receivingNote":38');
  });

  it('a 128-pad kit result is valid JSON under the character cap and not truncated', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_build_drum_kit', {
      trackId: bass(live),
      pads: Array.from({ length: 128 }, (_, note) => ({ note, filePath: 'C:\\Kit\\one.wav' })),
    });
    expect(res.isError).toBeFalsy();
    const text = JSON.stringify(res.structuredContent);
    expect(text.length).toBeLessThan(25_000);
    const data = JSON.parse(text) as {
      pads: unknown[];
      _meta?: { loopholeResult?: { truncated?: unknown } };
    };
    expect(data.pads).toHaveLength(128);
    expect(data._meta?.loopholeResult?.truncated).toBeFalsy();
  });

  it('a plain Error from Live part way through reports SDK_REJECTED with the rack, the pad and the Simpler', async () => {
    const live = FakeLiveBridge.seeded();
    const real = live.loadSample.bind(live);
    let calls = 0;
    vi.spyOn(live, 'loadSample').mockImplementation((id, path) => {
      calls += 1;
      return calls === 2
        ? Promise.reject(new Error('Live cannot decode the file'))
        : real(id, path);
    });
    conn = await connect(live);
    const trackId = bass(live);
    const res = await callTool(conn.client, 'live_build_drum_kit', {
      trackId,
      pads: [
        { note: 36, filePath: 'C:\\Kit\\kick.wav' },
        { note: 38, filePath: 'C:\\Kit\\snare.wav' },
      ],
    });
    expect(res.isError).toBe(true);
    expect(resultCode(res)).toBe('SDK_REJECTED');
    const text = JSON.stringify(res.content) + JSON.stringify(res.structuredContent);
    expect(text).not.toContain('Unexpected internal failure');
    expect(text).toContain('Live cannot decode the file');
    expect(text).toContain('note 38');
    const rack = live
      .listDevices(trackId, { includeChains: true })
      .find((device) => device.type === 'drum-rack')!;
    expect(text).toContain(rack.id);
    expect(text).toContain(rack.chains![1]!.devices[0]!.id);
  });

  it('refuses before changing anything: duplicate notes, a missing file, an audio track', async () => {
    const live = FakeLiveBridge.seeded();
    live.markFileMissing('C:\\Kit\\gone.wav');
    conn = await connect(live);
    const trackId = bass(live);
    const audio = live.listTracks().find((track) => track.kind === 'audio')!.id;
    const calls: [unknown, string][] = [
      [
        {
          trackId,
          pads: [
            { note: 36, filePath: 'C:\\Kit\\a.wav' },
            { note: 36, filePath: 'C:\\Kit\\b.wav' },
          ],
        },
        'BAD_INPUT',
      ],
      [{ trackId, pads: [{ note: 36, filePath: 'C:\\Kit\\gone.wav' }] }, 'BAD_INPUT'],
      [{ trackId: audio, pads: [{ note: 36, filePath: 'C:\\Kit\\a.wav' }] }, 'WRONG_TYPE'],
    ];
    for (const [args, expected] of calls) {
      const res = await callTool(
        conn.client,
        'live_build_drum_kit',
        args as Record<string, unknown>,
      );
      expect(resultCode(res)).toBe(expected);
    }
    expect(live.transactionCount).toBe(0);
  });
});
