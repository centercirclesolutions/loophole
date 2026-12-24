/**
 * `live_import_audio` (write, file operation).
 *
 * Copy an audio file into the Live project folder and return the path of the copy.
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { FilePath } from './shape.js';

const inputSchema = z.object({ filePath: FilePath }).strict();

export const importAudioTool = defineTool({
  name: 'live_import_audio',
  title: 'Import audio file',
  description:
    'Copy an audio file into the Live project folder so Live manages it, and return importedPath, the path to ' +
    'use in later calls. The path must be absolute, point at an existing file and end in .wav .aif .aiff ' +
    '.flac .mp3 .ogg or .m4a; anything else is refused before Live is called (BAD_INPUT). This is a file ' +
    'copy, not a Set edit: whether it adds an undo step, and whether undo removes the copy, is not verified. ' +
    "Live 12.4.25 only imports files from Ableton's own extension folders and refuses any other with " +
    'SDK_REJECTED; the error names a folder to copy the file into first. ' +
    'The audio clip tools do this import for you by default, so call this only to import a file without ' +
    'creating a clip. Importing the same file twice makes Live pick the copy name.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const result = await bridge.importIntoProject(args.filePath);
    return ok(
      { sourcePath: result.sourcePath, importedPath: result.importedPath },
      'Copied the file into the project folder. Use importedPath in later calls.',
    );
  },
});
