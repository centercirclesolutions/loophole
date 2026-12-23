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
    'and time signature. A scene without a tempo of its own has tempo null, and one without a time signature ' +
    'of its own has null signature numbers (Live reports -1 for these; proven in Live 12.4.25). ' +
    'A scene whose tempo or signature was switched off in Live still shows its last values here (Live 13.0b32), ' +
    'and nothing in the result tells the two apart. ' +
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
