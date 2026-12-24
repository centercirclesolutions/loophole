/**
 * Every tool that imports audio, when Live refuses the import: by default the file is used
 * where it is and the result says so; asked for by name, the refusal is an error.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  type Connected,
} from './harness.js';

const WAV = 'C:\\Samples\\kick.wav';

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

function trackId(live: FakeLiveBridge, name: string): string {
  return live.listTracks().find((track) => track.name === name)!.id;
}

function audioTrackId(live: FakeLiveBridge): string {
  return live.listTracks().find((track) => track.kind === 'audio')!.id;
}

async function lane(live: FakeLiveBridge): Promise<string> {
  return (await live.createTakeLane(audioTrackId(live) as never)).id;
}

const CASES: readonly {
  readonly tool: string;
  readonly args: (live: FakeLiveBridge) => Promise<object> | object;
}[] = [
  {
    tool: 'live_create_session_audio_clip',
    args: (live) => ({
      filePath: WAV,
      slotId: live.listClips(audioTrackId(live) as never).find((clip) => clip.kind === 'empty')!.id,
    }),
  },
  {
    tool: 'live_create_arrangement_audio_clip',
    args: (live) => ({ filePath: WAV, trackId: audioTrackId(live), startBeat: 64 }),
  },
  {
    tool: 'live_create_take_lane_audio_clip',
    args: async (live) => ({ filePath: WAV, takeLaneId: await lane(live), startBeat: 64 }),
  },
  {
    tool: 'live_load_sample',
    args: (live) => ({ filePath: WAV, trackId: trackId(live, 'Bass') }),
  },
  {
    tool: 'live_build_drum_kit',
    args: (live) => ({ pads: [{ note: 36, filePath: WAV }], trackId: trackId(live, 'Bass') }),
  },
  { tool: 'live_build_drum_setup', args: () => ({ pads: [{ note: 36, filePath: WAV }] }) },
];

describe('when Live refuses the import', () => {
  it.each(CASES)('$tool uses the file where it is and says so', async ({ tool, args }) => {
    const live = FakeLiveBridge.seeded();
    live.markFileUnimportable(WAV);
    conn = await connect(live);
    const res = await callTool(conn.client, tool, { ...(await args(live)) });
    assertNoForbiddenShapes(res);
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent!.notImported).toContain(WAV);
    expect(res.structuredContent).not.toHaveProperty('importedFrom');
    expect(JSON.stringify(res.content)).toContain('Not copied into the project folder');
  });

  it.each(CASES)('$tool fails with importIntoProject true', async ({ tool, args }) => {
    const live = FakeLiveBridge.seeded();
    live.markFileUnimportable(WAV);
    conn = await connect(live);
    const res = await callTool(conn.client, tool, {
      ...(await args(live)),
      importIntoProject: true,
    });
    expect(res.isError).toBe(true);
    expect(resultCode(res)).toBe('SDK_REJECTED');
  });

  it.each(CASES)('$tool says nothing about it when the import works', async ({ tool, args }) => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const res = await callTool(conn.client, tool, { ...(await args(live)) });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).not.toHaveProperty('notImported');
    expect(JSON.stringify(res.content)).not.toContain('Not copied');
  });

  it('live_import_audio fails, because the copy is all it does', async () => {
    const live = FakeLiveBridge.seeded();
    live.markFileUnimportable(WAV);
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_import_audio', { filePath: WAV });
    expect(res.isError).toBe(true);
    expect(resultCode(res)).toBe('SDK_REJECTED');
  });
});
