import nodePath from 'node:path';

import { describe, expect, it } from 'vitest';

import { validateAudioFilePath, type FilePathDeps, type FileStat } from './file-path.js';

const fileStat: FileStat = { isFile: () => true, isDirectory: () => false };
const dirStat: FileStat = { isFile: () => false, isDirectory: () => true };

function deps(
  pathApi: FilePathDeps['path'],
  files: Readonly<Record<string, FileStat>>,
  seen: string[] = [],
): FilePathDeps {
  return {
    path: pathApi,
    stat: (path) => {
      seen.push(path);
      const found = files[path];
      if (found === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return found;
    },
  };
}

function thrown(run: () => unknown): { code?: unknown; message?: string } {
  try {
    run();
  } catch (error) {
    return error as { code?: unknown; message?: string };
  }
  throw new Error('expected the call to throw');
}

function refused(run: () => unknown, message: RegExp): void {
  const error = thrown(run);
  expect(error.code).toBe('BAD_INPUT');
  expect(error.message).toMatch(message);
}

describe('validateAudioFilePath on a Windows host', () => {
  const win = nodePath.win32;
  const files = { 'C:\\Samples\\kick.wav': fileStat, 'C:\\Samples\\Kits': dirStat };

  it('accepts an existing file and returns it normalised', () => {
    const seen: string[] = [];
    expect(validateAudioFilePath('C:/Samples/kick.wav', deps(win, files, seen))).toBe(
      'C:\\Samples\\kick.wav',
    );
    expect(seen).toEqual(['C:\\Samples\\kick.wav']);
  });

  it('refuses a missing file, a directory and a path with no drive', () => {
    refused(
      () => validateAudioFilePath('C:\\Samples\\gone.wav', deps(win, files)),
      /No file exists/,
    );
    refused(
      () =>
        validateAudioFilePath(
          'C:\\Samples\\Kits.wav',
          deps(win, { 'C:\\Samples\\Kits.wav': dirStat }),
        ),
      /not a file/,
    );
    refused(() => validateAudioFilePath('/Users/me/kick.wav', deps(win, files)), /no drive letter/);
  });

  it('refuses relative, UNC, wrong-extension and dot-dot paths before touching the disk', () => {
    const seen: string[] = [];
    for (const path of [
      'Samples\\kick.wav',
      '\\\\server\\share\\kick.wav',
      'C:\\Samples\\kick.txt',
      'C:\\Samples\\..\\kick.wav',
    ]) {
      expect(thrown(() => validateAudioFilePath(path, deps(win, files, seen))).code).toBe(
        'BAD_INPUT',
      );
    }
    expect(seen).toEqual([]);
  });

  it('reports an unreadable file as BAD_INPUT, not as an internal failure', () => {
    const denied: FilePathDeps = {
      path: win,
      stat: () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      },
    };
    refused(() => validateAudioFilePath('C:\\Samples\\kick.wav', denied), /cannot be read/);
  });

  it('passes the path to Live when the host will not let it stat (sandboxed fs)', () => {
    // Live 12.4.25's Extension Host: statSync on an existing WAV threw without ENOENT.
    for (const code of [undefined, 'ERR_ACCESS_DENIED', 'ENOSYS']) {
      const sandboxed: FilePathDeps = {
        path: win,
        stat: () => {
          throw Object.assign(new Error('not allowed here'), code === undefined ? {} : { code });
        },
      };
      expect(validateAudioFilePath('C:\\Samples\\kick.wav', sandboxed)).toBe(
        'C:\\Samples\\kick.wav',
      );
    }
  });

  it('still refuses bad syntax before asking the host at all', () => {
    const sandboxed: FilePathDeps = {
      path: win,
      stat: () => {
        throw new Error('not allowed here');
      },
    };
    refused(() => validateAudioFilePath('C:\\Samples\\..\\kick.wav', sandboxed), /\.\./);
    refused(() => validateAudioFilePath('C:\\Windows\\win.ini', sandboxed), /extension/);
  });
});

describe('validateAudioFilePath on a POSIX host', () => {
  const posix = nodePath.posix;
  const files = { '/Users/me/kick.wav': fileStat };

  it('accepts an existing absolute path', () => {
    expect(validateAudioFilePath('/Users/me/kick.wav', deps(posix, files))).toBe(
      '/Users/me/kick.wav',
    );
  });

  it('refuses a Windows drive path and a missing file', () => {
    refused(
      () => validateAudioFilePath('C:\\Samples\\kick.wav', deps(posix, files)),
      /not an absolute path on this machine/,
    );
    refused(
      () => validateAudioFilePath('/Users/me/gone.wav', deps(posix, files)),
      /No file exists/,
    );
  });
});

describe('validateAudioFilePath against the real file system', () => {
  it('refuses a directory with an audio-looking name and a missing file', () => {
    const missing = nodePath.join(process.cwd(), 'definitely-missing-audio-file.wav');
    expect(thrown(() => validateAudioFilePath(missing)).code).toBe('BAD_INPUT');
  });
});
