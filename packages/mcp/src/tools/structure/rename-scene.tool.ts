/** `live_rename_scene` (write): set a scene's name. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { SceneReference } from '../../schemas/primitives.js';

const inputSchema = z
  .object({
    sceneId: SceneReference,
    name: z.string().max(256).describe('New scene name; an empty string clears it'),
  })
  .strict();

export const renameSceneTool = defineTool({
  name: 'live_rename_scene',
  title: 'Rename scene',
  description:
    'Set the name of one scene. One undo step. Returns the scene reference and its name after the write.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Idempotent: writing the same name again lands the same state.
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const scene = await bridge.setSceneName(args.sceneId, args.name);
    return ok({ sceneId: scene.id, name: scene.name }, 'Renamed the scene.');
  },
});
