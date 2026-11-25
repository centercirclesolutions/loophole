/** `live_create_scene` (write): add an empty scene, shifting later scenes down. */

import { z } from 'zod';

import { runCreateScene } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';

const inputSchema = z
  .object({
    index: z
      .number()
      .int()
      .min(-1)
      .optional()
      .describe('Position of the new scene, from 0; -1 (the default) appends it'),
  })
  .strict();

export const createSceneTool = defineTool({
  name: 'live_create_scene',
  title: 'Create scene',
  description:
    'Create an empty scene at index (0 inserts first, -1 or omitted appends). Later scenes shift down by one, ' +
    'and an empty clip slot appears at that position on every regular track, so existing clip and slot ' +
    'references keep pointing at the same clips. An index past the end is BAD_INPUT. One undo step. Returns ' +
    'the new scene reference (sceneId), its actual index and its name.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: each call adds another scene.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const { value: scene, index } = await runCreateScene(bridge, args.index ?? -1);
    return ok(
      { sceneId: scene.id, index, name: scene.name },
      `Created a scene at index ${String(index)}.`,
    );
  },
});
