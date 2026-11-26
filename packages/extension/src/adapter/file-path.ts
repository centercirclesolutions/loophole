/**
 * Validation of an audio file path before it reaches the SDK. SDK-free on purpose (only
 * `node:path` and `node:fs`), so it runs under CI with `path.win32` and `path.posix`
 * passed in explicitly. The platform-independent rules (absolute, allowed extension, no
 * UNC, no `..`) are core's `assertAudioFilePath`; this adds what only the host machine can
 * answer: is the path absolute for THIS platform, and is there a regular file there.
 */

import { statSync } from 'node:fs';
import nodePath from 'node:path';

import { assertAudioFilePath, badInput } from '@othmanadi/loophole-core';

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
    throw badInput(
      `The file at "${filePath}" cannot be read.`,
      'Check that the path is correct and that this user may read it.',
    );
  }
  if (stat.isDirectory() || !stat.isFile()) {
    throw badInput(`"${filePath}" is not a file.`, 'Pass the path of an audio file, not a folder.');
  }
  return normalised;
}
