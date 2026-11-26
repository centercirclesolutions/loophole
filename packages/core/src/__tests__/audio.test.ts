/** Audio import, audio clip creation, warp, and the pure rules behind them. */

import { describe, expect, it } from 'vitest';

import type { ClipLoopSettingsDTO } from '../dtos.js';
import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import type { ClipId, ClipSlotId, TrackId } from '../ids.js';
import {
  assertAudioFilePath,
  assertValidAudioClipArgs,
  assertValidAudioWarpPatch,
  assertValidLoopSettings,
  pathBasename,
  pathExtension,
} from '../transforms/audio.js';

const WAV = 'C:\\Samples\\kick.wav';

function badInput(action: () => void): void {
  expect(action).toThrow(expect.objectContaining({ code: 'BAD_INPUT' }) as Error);
}

function audioTrack(bridge: FakeLiveBridge): TrackId {
  return bridge.listTracks().find((track) => track.kind === 'audio')!.id;
}

function emptyAudioSlot(bridge: FakeLiveBridge): ClipSlotId {
  const empty = bridge.listClips(audioTrack(bridge)).find((clip) => clip.kind === 'empty');
  return empty!.id;
}

describe('assertAudioFilePath', () => {
  it('accepts Windows drive paths with either slash and POSIX paths', () => {
    expect(() => assertAudioFilePath('C:\\Samples\\kick.wav')).not.toThrow();
    expect(() => assertAudioFilePath('d:/Samples/loop.AIFF')).not.toThrow();
    expect(() => assertAudioFilePath('/Users/me/kick.flac')).not.toThrow();
  });

  it.each([
    ['empty', ''],
    ['relative', 'samples\\kick.wav'],
    ['relative with dot', './kick.wav'],
    ['drive-relative', 'C:kick.wav'],
    ['UNC', '\\\\server\\share\\kick.wav'],
    ['UNC with forward slashes', '//server/share/kick.wav'],
    ['device path', '\\\\?\\C:\\kick.wav'],
    ['dot-dot segment', 'C:\\Samples\\..\\Secret\\kick.wav'],
    ['NUL byte before a bad extension', 'C:\\Samples\\kick.wav\0.txt'],
    ['NUL byte inside an audio name', 'C:\\a\\k\0.wav'],
    ['alternate data stream', 'C:\\x\\notes.txt:hidden.wav'],
    ['colon after the drive prefix', 'C:\\x:y\\kick.wav'],
    ['not audio', 'C:\\Users\\me\\.ssh\\id_rsa'],
    ['wrong extension', 'C:\\Samples\\notes.txt'],
    ['no extension', 'C:\\Samples\\kick'],
    ['hidden file with no extension', 'C:\\Samples\\.wav'],
  ])('refuses %s', (_label, path) => {
    badInput(() => assertAudioFilePath(path));
  });

  it('reads basenames and extensions from either separator', () => {
    expect(pathBasename('C:\\a\\b\\kick.wav')).toBe('kick.wav');
    expect(pathBasename('/a/b/kick.wav')).toBe('kick.wav');
    expect(pathExtension('C:\\a\\KICK.WAV')).toBe('.wav');
    expect(pathExtension('C:\\a.b\\kick')).toBe('');
  });
});

describe('loop settings rules', () => {
  const loop = (patch: Partial<ClipLoopSettingsDTO>): ClipLoopSettingsDTO => ({
    looping: true,
    startMarker: 0,
    endMarker: 2,
    loopStart: 0,
    loopEnd: 1,
    ...patch,
  });

  it('accepts the SDK example', () => {
    expect(() => assertValidLoopSettings(true, loop({}))).not.toThrow();
  });
  it('needs isWarped to be defined', () => {
    badInput(() => assertValidLoopSettings(undefined, loop({})));
  });
  it('needs startMarker <= endMarker', () => {
    badInput(() => assertValidLoopSettings(true, loop({ startMarker: 3, endMarker: 2 })));
  });
  it('needs a loop of at least 0.25 beats, and accepts exactly 0.25', () => {
    badInput(() => assertValidLoopSettings(true, loop({ loopEnd: 0.2 })));
    expect(() => assertValidLoopSettings(true, loop({ loopEnd: 0.25 }))).not.toThrow();
  });
  it('with looping false, loop equals the markers', () => {
    badInput(() => assertValidLoopSettings(true, loop({ looping: false })));
    badInput(() =>
      assertValidLoopSettings(true, loop({ looping: false, loopStart: 0, loopEnd: 1.5 })),
    );
    expect(() =>
      assertValidLoopSettings(true, loop({ looping: false, loopStart: 0, loopEnd: 2 })),
    ).not.toThrow();
  });
  it('unwarped: no looping and no negative positions', () => {
    badInput(() => assertValidLoopSettings(false, loop({})));
    badInput(() =>
      assertValidLoopSettings(
        false,
        loop({ looping: false, startMarker: -1, loopStart: -1, endMarker: 2, loopEnd: 2 }),
      ),
    );
    expect(() =>
      assertValidLoopSettings(false, loop({ looping: false, loopEnd: 2 })),
    ).not.toThrow();
  });
  it('refuses non-finite positions', () => {
    badInput(() => assertValidLoopSettings(true, loop({ endMarker: Number.NaN })));
  });
  it('clip args check path, start, duration and loop together', () => {
    badInput(() => assertValidAudioClipArgs({ filePath: 'kick.wav' }));
    badInput(() => assertValidAudioClipArgs({ filePath: WAV, startTime: -1 }));
    badInput(() => assertValidAudioClipArgs({ filePath: WAV, duration: 0 }));
    badInput(() => assertValidAudioClipArgs({ filePath: WAV, loopSettings: loop({}) }));
    expect(() => assertValidAudioClipArgs({ filePath: WAV, startTime: 0 })).not.toThrow();
  });
  it('warp patch needs a key and a known mode', () => {
    badInput(() => assertValidAudioWarpPatch({}));
    badInput(() => assertValidAudioWarpPatch({ warpMode: 'unknown' as never }));
    expect(() => assertValidAudioWarpPatch({ warpMode: 'complex-pro' })).not.toThrow();
  });
});

describe('importIntoProject', () => {
  it('returns a project-folder copy path, with no undo step', async () => {
    const bridge = FakeLiveBridge.seeded();
    const result = await bridge.importIntoProject(WAV);
    expect(result).toEqual({
      sourcePath: WAV,
      importedPath: '/fake-project/Samples/Imported/kick.wav',
    });
    expect(bridge.transactionCount).toBe(0);
  });
  it('refuses a relative path, a bad extension and a missing file as BAD_INPUT', async () => {
    const bridge = FakeLiveBridge.seeded();
    bridge.markFileMissing('C:\\Samples\\gone.wav');
    for (const path of ['kick.wav', 'C:\\Samples\\kick.txt', 'C:\\Samples\\gone.wav']) {
      await expect(bridge.importIntoProject(path)).rejects.toSatisfy((error: unknown) =>
        isBridgeErrorOfCode(error, 'BAD_INPUT'),
      );
    }
  });
});

describe('audio clip creation', () => {
  it('creates a Session audio clip in one undo step, carrying file and warp state', async () => {
    const bridge = FakeLiveBridge.seeded();
    const slot = emptyAudioSlot(bridge);
    const clip = await bridge.createSessionAudioClip(slot, { filePath: WAV, isWarped: true });
    expect(clip).toMatchObject({
      kind: 'audio',
      location: 'session',
      filePath: WAV,
      warping: true,
      warpMode: 'beats',
      duration: 4,
    });
    expect(bridge.transactionCount).toBe(1);
    expect(bridge.getClip(clip.id as ClipId)).toMatchObject({ filePath: WAV });
  });

  it('a Session slot on a MIDI track is WRONG_TYPE, an occupied slot is SDK_REJECTED', async () => {
    const bridge = FakeLiveBridge.seeded();
    const midiTrack = bridge.listTracks().find((track) => track.kind === 'midi')!.id;
    const midiSlot = bridge.listClips(midiTrack).find((clip) => clip.kind === 'empty');
    const taken = emptyAudioSlot(bridge);
    await bridge.createSessionAudioClip(taken, { filePath: WAV });
    if (midiSlot !== undefined) {
      await expect(bridge.createSessionAudioClip(midiSlot.id, { filePath: WAV })).rejects.toSatisfy(
        (error: unknown) => isBridgeErrorOfCode(error, 'WRONG_TYPE'),
      );
    }
    await expect(bridge.createSessionAudioClip(taken, { filePath: WAV })).rejects.toSatisfy(
      (error: unknown) => isBridgeErrorOfCode(error, 'SDK_REJECTED'),
    );
  });

  it('writes nothing and charges nothing when the loop rules fail', async () => {
    const bridge = FakeLiveBridge.seeded();
    const slot = emptyAudioSlot(bridge);
    await expect(
      bridge.createSessionAudioClip(slot, {
        filePath: WAV,
        loopSettings: { looping: true, startMarker: 0, endMarker: 2, loopStart: 0, loopEnd: 1 },
      }),
    ).rejects.toSatisfy((error: unknown) => isBridgeErrorOfCode(error, 'BAD_INPUT'));
    expect(bridge.transactionCount).toBe(0);
    expect(bridge.listClips(audioTrack(bridge)).find((c) => c.id === slot)).toBeDefined();
  });

  it('an Arrangement clip without duration takes the file natural length', async () => {
    const bridge = FakeLiveBridge.seeded();
    bridge.setAudioFileLength(WAV, 6);
    const clip = await bridge.createArrangementAudioClip(audioTrack(bridge), {
      filePath: WAV,
      startTime: 64,
    });
    expect(clip).toMatchObject({ startTime: 64, endTime: 70, duration: 6, warping: false });
  });

  it('applies isWarped and loop settings, and a looping clip is warped', async () => {
    const bridge = FakeLiveBridge.seeded();
    const clip = await bridge.createArrangementAudioClip(audioTrack(bridge), {
      filePath: WAV,
      startTime: 64,
      duration: 8,
      isWarped: true,
      loopSettings: { looping: true, startMarker: 0, endMarker: 2, loopStart: 0, loopEnd: 2 },
    });
    expect(clip).toMatchObject({
      looping: true,
      loopStart: 0,
      loopEnd: 2,
      endMarker: 2,
      warping: true,
    });
  });

  it('an audio-only track check: MIDI track is WRONG_TYPE for an Arrangement audio clip', async () => {
    const bridge = FakeLiveBridge.seeded();
    const midiTrack = bridge.listTracks().find((track) => track.kind === 'midi')!.id;
    await expect(
      bridge.createArrangementAudioClip(midiTrack, { filePath: WAV, startTime: 0 }),
    ).rejects.toSatisfy((error: unknown) => isBridgeErrorOfCode(error, 'WRONG_TYPE'));
  });
});

describe('setAudioWarp', () => {
  it('sets warp mode and warping in one undo step and reads them back', async () => {
    const bridge = FakeLiveBridge.seeded();
    const clip = await bridge.createArrangementAudioClip(audioTrack(bridge), {
      filePath: WAV,
      startTime: 64,
    });
    const before = bridge.transactionCount;
    const after = await bridge.setAudioWarp(clip.id as ClipId, {
      warping: true,
      warpMode: 'complex-pro',
    });
    expect(after).toMatchObject({ warping: true, warpMode: 'complex-pro' });
    expect(bridge.transactionCount).toBe(before + 1);
    expect(bridge.getClip(clip.id as ClipId)).toMatchObject({
      warping: true,
      warpMode: 'complex-pro',
    });
  });

  it('is idempotent and leaves the other field alone', async () => {
    const bridge = FakeLiveBridge.seeded();
    const clip = await bridge.createArrangementAudioClip(audioTrack(bridge), {
      filePath: WAV,
      startTime: 64,
      isWarped: true,
    });
    await bridge.setAudioWarp(clip.id as ClipId, { warpMode: 'tones' });
    const again = await bridge.setAudioWarp(clip.id as ClipId, { warpMode: 'tones' });
    expect(again).toMatchObject({ warping: true, warpMode: 'tones' });
  });

  it('refuses an empty patch (BAD_INPUT) and a MIDI clip (WRONG_TYPE) without an undo step', async () => {
    const bridge = FakeLiveBridge.seeded();
    const audio = await bridge.createArrangementAudioClip(audioTrack(bridge), {
      filePath: WAV,
      startTime: 64,
    });
    const midiTrack = bridge.listTracks().find((track) => track.kind === 'midi')!.id;
    const midi = bridge.listClips(midiTrack).find((clip) => clip.kind === 'midi')!;
    const steps = bridge.transactionCount;
    await expect(bridge.setAudioWarp(audio.id as ClipId, {})).rejects.toSatisfy((error: unknown) =>
      isBridgeErrorOfCode(error, 'BAD_INPUT'),
    );
    await expect(bridge.setAudioWarp(midi.id as ClipId, { warping: true })).rejects.toSatisfy(
      (error: unknown) => isBridgeErrorOfCode(error, 'WRONG_TYPE'),
    );
    expect(bridge.transactionCount).toBe(steps);
  });
});
