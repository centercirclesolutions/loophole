/**
 * `live_get_environment` (read).
 *
 * Where the extension runs: its temp and storage directories and Live's UI language. The
 * host's user id is deliberately not reported: it is undocumented and personal.
 */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';

const inputSchema = z.object({}).strict();

export const getEnvironmentTool = defineTool({
  name: 'live_get_environment',
  title: 'Get environment',
  description:
    "Read where the Loophole extension runs inside Live: tempDirectory (the extension's scratch folder: a " +
    'sanctioned place to write a file you generate, such as a WAV, before live_import_audio or ' +
    'live_create_arrangement_audio_clip; Live may clean it up between sessions, so do not keep anything ' +
    "there), storageDirectory (the extension's persistent folder, which survives restarts of Live; it holds " +
    "the extension's own state, so write nothing there), and language (Live's UI language as an uppercase " +
    'two-letter code such as EN, DE or JA, useful because built-in device names may be localized: whether ' +
    'live_insert_device needs the English name in another language is not verified). Each is null when ' +
    'Live reports none. The paths are on the machine running Live. Read only: nothing in the Set changes.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: (_args, bridge) => {
    const environment = bridge.getEnvironment();
    const where =
      environment.tempDirectory === null
        ? 'Live reported no temp directory'
        : `temp directory ${environment.tempDirectory}`;
    return Promise.resolve(
      ok(
        {
          tempDirectory: environment.tempDirectory,
          storageDirectory: environment.storageDirectory,
          language: environment.language,
        },
        `Environment: ${where}, language ${environment.language ?? 'unknown'}.`,
      ),
    );
  },
});
