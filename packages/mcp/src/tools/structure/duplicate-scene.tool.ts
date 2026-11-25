/** `live_duplicate_scene` (write): copy a scene and its clips to a new scene right after it. */

import { z } from 'zod';

import { runDuplicateScene } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { SceneReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ sceneId: SceneReference }).strict();

export const duplicateSceneTool = defineTool({
  name: 'live_duplicate_scene',
  title: 'Duplicate scene',
  description:
    'Duplicate one scene: a new scene right after it is expected to hold a copy of every track clip in that scene ' +
    '(not verified; any copied clips have new references, and Live may name the copy differently, so use the ' +
    'returned name). Expected to be one undo step (not verified). Returns the new scene reference (sceneId), its index and its name.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: each call adds another scene.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const { value: scene, index } = await runDuplicateScene(bridge, args.sceneId);
    return ok(
      { sceneId: scene.id, index, name: scene.name },
      `Duplicated the scene; the copy is at index ${String(index)}.`,
    );
  },
});
