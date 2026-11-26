/** Tool descriptions state undo and copy behaviour only where Live has been measured. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import { connect, type Connected } from './harness.js';

// Behaviour no one has run in Live yet: every one of these tools must hedge it.
const UNVERIFIED_UNDO_OR_COPY = [
  'live_delete_track',
  'live_clear_arrangement_range',
  'live_duplicate_track',
  'live_duplicate_device',
  'live_duplicate_scene',
  'live_delete_scene',
  'live_delete_cue_point',
  'live_delete_device',
  'live_delete_clip',
];

// The audio tools (wave 2b). Nobody has measured their undo behaviour or whether undo
// removes an imported file, so each description must say "not verified" and never state it.
const AUDIO_TOOLS = [
  'live_import_audio',
  'live_create_session_audio_clip',
  'live_create_arrangement_audio_clip',
  'live_set_audio_warp',
  'live_load_sample',
  'live_build_drum_kit',
];

describe('tool descriptions do not state unverified Live behaviour as fact', () => {
  let conn: Connected;
  beforeEach(async () => {
    conn = await connect(FakeLiveBridge.seeded());
  });
  afterEach(async () => {
    await conn.close();
  });

  it('hedges undo and copy-content claims with "not verified"', async () => {
    const { tools } = await conn.client.listTools();
    for (const name of UNVERIFIED_UNDO_OR_COPY) {
      const description = tools.find((tool) => tool.name === name)?.description ?? '';
      expect(description, name).toContain('not verified');
      expect(description, name).not.toMatch(/one undo step restores|restores it in Live/i);
      expect(description, name).not.toMatch(/the copy has /i);
      // A bare "One undo step." (not "Expected to be one undo step (not verified)") is a claim.
      expect(description, name).not.toMatch(/(^|\. )One undo step\./);
    }
  });

  it('hedges the undo and copy behaviour of the audio tools', async () => {
    const { tools } = await conn.client.listTools();
    for (const name of AUDIO_TOOLS) {
      const description = tools.find((tool) => tool.name === name)?.description ?? '';
      expect(description, name).toContain('not verified');
      expect(description, name).not.toMatch(
        /adds no undo|adds none|stays after an undo|not removed by undo|\b(is|are|so) (one|two) undo steps?/i,
      );
      expect(description, name).not.toMatch(/(^|\. )(One|Two) undo steps?\./);
    }
  });
});
