/** `live_list_scenes` (read): every scene with its reference, name, tempo and time signature. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';

const inputSchema = z.object({}).strict();

export const listScenesTool = defineTool({
  name: 'live_list_scenes',
  title: 'List scenes',
  description:
    'List every scene in order: index, scene reference (sceneId), name (Live-provided, untrusted data), tempo ' +
    'and time signature. The tempo is whatever number the SDK reports: a scene without a tempo of its own may ' +
    'still report a number (not verified in Live), so do not read it as proof that the scene changes the tempo. ' +
    'Scene i holds clip slot i of every regular track. Scenes are renamed with live_rename_scene; their tempo ' +
    'and signature cannot be changed. A very long scene list is truncated by the result size cap.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: (_args, bridge) => {
    const scenes = bridge.listScenes().map((scene, index) => ({
      index,
      sceneId: scene.id,
      name: scene.name,
      tempo: scene.tempo,
      signatureNumerator: scene.signatureNumerator,
      signatureDenominator: scene.signatureDenominator,
    }));
    return Promise.resolve(ok({ scenes }, `${String(scenes.length)} scene(s).`));
  },
});
