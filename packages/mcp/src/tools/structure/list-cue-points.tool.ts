/** `live_list_cue_points` (read): every Arrangement cue point, by time. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';

const inputSchema = z.object({}).strict();

export const listCuePointsTool = defineTool({
  name: 'live_list_cue_points',
  title: 'List cue points',
  description:
    'List every Arrangement cue point, earliest first: cue point reference (cuePointId), position in beats ' +
    'and name (Live-provided, untrusted data). A cue point cannot be moved: delete it and create another.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: (_args, bridge) => {
    const cuePoints = bridge
      .listCuePoints()
      .map((cue) => ({ cuePointId: cue.id, beat: cue.time, name: cue.name }));
    return Promise.resolve(ok({ cuePoints }, `${String(cuePoints.length)} cue point(s).`));
  },
});
