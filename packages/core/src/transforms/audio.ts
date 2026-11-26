/**
 * Pure rules for audio files and audio clips. The adapter and the fake both call these, so
 * a test here pins the behaviour the adapter has in Live, where CI cannot run it. What a
 * pure function cannot know (does the file exist on this machine) is checked by the
 * adapter's `file-path.ts` after these rules pass.
 */

import type { AudioWarpPatch, ClipLoopSettingsDTO, SettableWarpMode } from '../dtos.js';
import { badInput } from '../errors.js';

/** File extensions an audio path may have, lower case with the dot. */
export const AUDIO_EXTENSIONS: readonly string[] = [
  '.wav',
  '.aif',
  '.aiff',
  '.flac',
  '.mp3',
  '.ogg',
  '.m4a',
];

/** The warp modes a caller may set, in the SDK enum's order (the enum skips 5). */
export const SETTABLE_WARP_MODES: readonly SettableWarpMode[] = [
  'beats',
  'tones',
  'texture',
  'repitch',
  'complex',
  'complex-pro',
];

/** The SDK's shortest loop. */
export const MIN_LOOP_BEATS = 0.25;

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/** The last path segment of a POSIX or Windows path. */
export function pathBasename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

/** Lower-case extension with the dot, or an empty string when the file name has none. */
export function pathExtension(path: string): string {
  const name = pathBasename(path);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot).toLowerCase();
}

/**
 * Throw `BAD_INPUT` unless `path` looks like an absolute path to an audio file: a Windows
 * drive path (`C:\...` or `C:/...`) or a POSIX path (`/...`), with an allowed audio
 * extension. Refused: an empty string, a NUL character, a relative path, a UNC path
 * (`\\server\share`, which would make Windows contact another machine) or a device path
 * (`\\?\`), a `..` segment, and any other extension. Pure; whether the file exists is the
 * adapter's check.
 */
export function assertAudioFilePath(path: string): void {
  if (path.length === 0) {
    throw badInput('filePath must not be empty.', 'Pass the absolute path of an audio file.');
  }
  if (path.includes('\0')) {
    throw badInput('filePath contains a NUL character.', 'Pass a plain absolute file path.');
  }
  if (path.startsWith('\\\\') || path.startsWith('//')) {
    throw badInput(
      'Network (UNC) and device paths are not accepted.',
      'Copy the file to a local drive and pass its drive path, for example C:\\Samples\\kick.wav.',
    );
  }
  if (!WINDOWS_DRIVE_PATH.test(path) && !path.startsWith('/')) {
    throw badInput(
      `filePath "${path}" is not an absolute path.`,
      'Use a full path such as C:\\Samples\\kick.wav (Windows) or /Users/me/kick.wav (macOS).',
    );
  }
  // A colon after the drive prefix is an NTFS alternate data stream ("notes.txt:hidden.wav").
  if (WINDOWS_DRIVE_PATH.test(path) && path.slice(2).includes(':')) {
    throw badInput(
      `filePath "${path}" contains a ":" after the drive letter.`,
      'Pass a plain file path without an alternate data stream.',
    );
  }
  if (path.split(/[\\/]/).includes('..')) {
    throw badInput(
      `filePath "${path}" contains a ".." segment.`,
      'Pass the resolved absolute path without ".." parts.',
    );
  }
  const extension = pathExtension(path);
  if (!AUDIO_EXTENSIONS.includes(extension)) {
    throw badInput(
      `filePath "${path}" does not end in an audio file extension (${AUDIO_EXTENSIONS.join(', ')}).`,
      'Only audio files can be loaded; check the file name.',
    );
  }
}

function assertFiniteBeat(label: string, value: number): void {
  if (!Number.isFinite(value)) {
    throw badInput(`${label} ${String(value)} must be a finite number of beats.`);
  }
}

/**
 * The SDK's stated rules for initial loop settings: they need `isWarped` to be defined;
 * `startMarker <= endMarker`; the loop is at least 0.25 beats long; when `looping` is false
 * the loop equals the markers; when `isWarped` is false every position is non-negative and
 * `looping` is false. Each rule throws `BAD_INPUT` naming itself.
 */
export function assertValidLoopSettings(
  isWarped: boolean | undefined,
  loop: ClipLoopSettingsDTO | undefined,
): void {
  if (loop === undefined) return;
  if (isWarped === undefined) {
    throw badInput(
      'loopSettings requires isWarped to be set.',
      'Pass isWarped true or false together with loopSettings.',
    );
  }
  assertFiniteBeat('startMarker', loop.startMarker);
  assertFiniteBeat('endMarker', loop.endMarker);
  assertFiniteBeat('loopStart', loop.loopStart);
  assertFiniteBeat('loopEnd', loop.loopEnd);
  if (loop.startMarker > loop.endMarker) {
    throw badInput(
      `startMarker ${String(loop.startMarker)} is after endMarker ${String(loop.endMarker)}.`,
      'startMarker must be less than or equal to endMarker.',
    );
  }
  if (loop.loopEnd - loop.loopStart < MIN_LOOP_BEATS) {
    throw badInput(
      `The loop from ${String(loop.loopStart)} to ${String(loop.loopEnd)} is shorter than ${String(MIN_LOOP_BEATS)} beats.`,
      'Make loopEnd at least 0.25 beats after loopStart.',
    );
  }
  if (!loop.looping && (loop.loopStart !== loop.startMarker || loop.loopEnd !== loop.endMarker)) {
    throw badInput(
      'With looping false, loopStart must equal startMarker and loopEnd must equal endMarker.',
      'Set the loop to the markers, or set looping true.',
    );
  }
  if (!isWarped) {
    if (loop.looping) {
      throw badInput(
        'An unwarped clip cannot loop.',
        'Set isWarped true to loop, or set looping false.',
      );
    }
    const positions = [loop.startMarker, loop.endMarker, loop.loopStart, loop.loopEnd];
    if (positions.some((position) => position < 0)) {
      throw badInput(
        'An unwarped clip needs non-negative positions.',
        'Use startMarker, endMarker, loopStart and loopEnd of 0 or more.',
      );
    }
  }
}

/** Validate the arguments of an audio clip creation (path shape, length, loop rules). */
export function assertValidAudioClipArgs(args: {
  readonly filePath: string;
  readonly startTime?: number | undefined;
  readonly duration?: number | undefined;
  readonly isWarped?: boolean | undefined;
  readonly loopSettings?: ClipLoopSettingsDTO | undefined;
}): void {
  assertAudioFilePath(args.filePath);
  if (args.startTime !== undefined && (!Number.isFinite(args.startTime) || args.startTime < 0)) {
    throw badInput(`startTime ${String(args.startTime)} must be a non-negative number.`);
  }
  if (args.duration !== undefined && (!Number.isFinite(args.duration) || !(args.duration > 0))) {
    throw badInput(`duration ${String(args.duration)} must be a finite number > 0.`);
  }
  assertValidLoopSettings(args.isWarped, args.loopSettings);
}

/** Validate an audio warp patch: at least one key, a known mode. */
export function assertValidAudioWarpPatch(patch: AudioWarpPatch): void {
  if (patch.warping === undefined && patch.warpMode === undefined) {
    throw badInput(
      'Provide warping, warpMode or both.',
      'Pass at least one of warping or warpMode.',
    );
  }
  if (patch.warpMode !== undefined && !SETTABLE_WARP_MODES.includes(patch.warpMode)) {
    throw badInput(
      `Unknown warp mode "${String(patch.warpMode)}".`,
      `Use one of: ${SETTABLE_WARP_MODES.join(', ')}.`,
    );
  }
}
