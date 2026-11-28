/** `live_delete_scene` (write, destructive): remove a scene and the clips in it. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { SceneReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ sceneId: SceneReference }).strict();

export const deleteSceneTool = defineTool({
  name: 'live_delete_scene',
  title: 'Delete scene',
  description:
    'Delete one scene together with the clip slot at its position on every regular track, clips included. ' +
    'Clip and slot references inside it become stale and later scenes shift up by one. The only remaining ' +
    'scene cannot be deleted (SDK_REJECTED; inferred from Live, unverified). One undo step (undo should bring it back in Live; not verified). ' +
    'Returns { deletedSceneId }.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: the second call finds a stale reference.
    idempotentHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    await bridge.deleteScene(args.sceneId);
    return ok({ deletedSceneId: args.sceneId }, 'Deleted the scene.');
  },
});
