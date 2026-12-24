/**
 * Validation of an audio file path before it reaches the SDK. SDK-free on purpose (only
 * `node:path` and `node:fs`), so it runs under CI with `path.win32` and `path.posix`
 * passed in explicitly. The platform-independent rules (absolute, allowed extension, no
 * UNC, no `..`) are core's `assertAudioFilePath`; this adds what only the host machine can
 * answer: is the path absolute for THIS platform, and is there a regular file there.
 */

import { accessSync, constants, statSync } from 'node:fs';
import nodePath from 'node:path';

import {
  assertAudioFilePath,
  badInput,
  sdkRejected,
  type BridgeError,
} from '@othmanadi/loophole-core';

/** The slice of `node:path` this helper uses (`path.win32` and `path.posix` both fit). */
export interface PathApi {
  readonly sep: string;
  isAbsolute(path: string): boolean;
  normalize(path: string): string;
}

/** What a stat reports; `statSync` results satisfy it. */
export interface FileStat {
  isFile(): boolean;
  isDirectory(): boolean;
}

export interface FilePathDeps {
  readonly path: PathApi;
  /** Throws (with a `code`, like `node:fs`) when the path cannot be read. */
  readonly stat: (path: string) => FileStat;
}

const defaultDeps: FilePathDeps = { path: nodePath, stat: (path) => statSync(path) };

const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/**
 * Check `filePath` and return it normalised for this platform, or throw `BAD_INPUT`.
 * Nothing is read from the file; only its existence and kind are checked.
 */
export function validateAudioFilePath(filePath: string, deps: FilePathDeps = defaultDeps): string {
  assertAudioFilePath(filePath);
  const windows = deps.path.sep === '\\';
  if (windows && !DRIVE_PATH.test(filePath)) {
    throw badInput(
      `filePath "${filePath}" has no drive letter.`,
      'On Windows pass a full path such as C:\\Samples\\kick.wav.',
    );
  }
  if (!windows && (DRIVE_PATH.test(filePath) || !deps.path.isAbsolute(filePath))) {
    throw badInput(
      `filePath "${filePath}" is not an absolute path on this machine.`,
      'Pass a full path starting with /.',
    );
  }
  const normalised = deps.path.normalize(filePath);
  let stat: FileStat;
  try {
    stat = deps.stat(normalised);
  } catch (error) {
    const code = (error as { readonly code?: unknown } | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw badInput(
        `No file exists at "${filePath}".`,
        'Check the path; the file must exist on the machine running Live.',
      );
    }
    if (code === 'EACCES' || code === 'EPERM') {
      throw badInput(
        `The file at "${filePath}" cannot be read.`,
        'Check that the path is correct and that this user may read it.',
      );
    }
    // Any other failure means the host would not let us ask (Live 12.4.25's Extension
    // Host refused statSync on existing WAVs on 2026-11-26, so every real file came back
    // "cannot be read"). The SDK's own audio example passes paths straight to Live, so
    // let Live decide: a bad path is rejected there and reported as SDK_REJECTED. The
    // syntax checks above still ran. Log the real cause where ExtensionHost.txt sees it.
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : typeof error;
    // console output is the only channel that reaches ExtensionHost.txt
    console.error(
      `[loophole] cannot stat an audio path (code=${String(code)}): ${reason}; passing it to Live unchecked`,
    );
    return normalised;
  }
  if (stat.isDirectory() || !stat.isFile()) {
    throw badInput(`"${filePath}" is not a file.`, 'Pass the path of an audio file, not a folder.');
  }
  return normalised;
}

/** Whether this process may read `path`. */
export function hostCanRead(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Turn a failed `importIntoProject` into an error that says what to do. Live 12.4.25 rejects
 * with no reason at all. Measured on 2026-12-23: a file outside the folders the Extension
 * Host may read always fails, and the same file inside one of them imports. So whether this
 * process can read the file says which case it is.
 */
export function importRefused(
  filePath: string,
  cause: unknown,
  readable: boolean,
  tempDirectory: string | null,
): BridgeError {
  const reason = cause instanceof Error && cause.message !== '' ? cause.message : undefined;
  if (readable) {
    return sdkRejected(
      `Live did not import "${filePath}" into the project folder${reason === undefined ? ' and gave no reason' : `: ${reason}`}.`,
      'Loophole can read the file, so check that Live can open it, or use it where it is.',
    );
  }
  return sdkRejected(
    `Live did not import "${filePath}" into the project folder: it only lets extensions import files from Ableton's own extension folders${reason === undefined ? '' : ` (${reason})`}.`,
    (tempDirectory === null
      ? ''
      : `To import it, copy the file into "${tempDirectory}" and import that copy. `) +
      'The tools that make a clip or load a sample can use the file where it is: leave out importIntoProject, or pass false.',
  );
}
