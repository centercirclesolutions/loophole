/**
 * Integration coverage for the tool catalogue over the MCP wire.
 *
 * A real `Client` lists the tools of a real `buildServer(FakeLiveBridge)` over an
 * in-memory transport, and we assert the published catalogue: exactly 61 tools,
 * the right names, a valid JSON-Schema `inputSchema` per tool, and the annotation
 * hints (readOnly for the reads only; destructive only for the delete and clear tools;
 * always closed-world). This catches tool-registration regressions and
 * input-schema drift, failures that unit tests alone can miss.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import { connect, EXPECTED_TOOL_NAMES, type Connected } from './harness.js';

/** The tools that delete or clear something; every other tool must not be destructive. */
const DESTRUCTIVE_TOOLS = new Set([
  'live_session_to_song',
  'live_clean_up_set',
  'live_clear_arrangement_range',
  'live_delete_clip',
  'live_delete_track',
  'live_delete_scene',
  'live_delete_cue_point',
  'live_delete_device',
  'live_batch',
]);

const READ_TOOLS = new Set([
  'live_get_song_overview',
  'live_get_set_report',
  'live_list_tracks',
  'live_get_environment',
  'live_list_take_lanes',
  'live_find_track',
  'live_list_clips',
  'live_get_notes',
  'live_get_clip',
  'live_list_devices',
  'live_get_device_params',
  'live_get_mixer',
  'live_get_chain_mixer',
  'live_list_scenes',
  'live_list_cue_points',
  'live_analyze_track_loudness',
  'live_get_last_selection',
]);

describe('listTools over MCP', () => {
  let conn: Connected;

  beforeEach(async () => {
    conn = await connect(FakeLiveBridge.seeded());
  });
  afterEach(async () => {
    await conn.close();
  });

  it('returns exactly 61 tools with the right names in a stable order', async () => {
    const { tools } = await conn.client.listTools();
    expect(tools).toHaveLength(61);
    expect(tools.map((t) => t.name)).toEqual([...EXPECTED_TOOL_NAMES]);
  });

  it('gives every tool a non-empty description and a valid object input schema', async () => {
    const { tools } = await conn.client.listTools();
    for (const tool of tools) {
      expect(tool.description, `${tool.name} description`).toBeTruthy();
      // The SDK publishes each Zod schema as JSON Schema; it must be an object
      // schema, and `.strict()` surfaces as additionalProperties: false.
      expect(tool.inputSchema.type, `${tool.name} schema type`).toBe('object');
      expect(tool.inputSchema, `${tool.name} is strict`).toMatchObject({
        additionalProperties: false,
      });
    }
  });

  it('publishes the documented required fields on representative tools', async () => {
    const { tools } = await conn.client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));

    // live_get_song_overview takes no args: an object schema with no required.
    const overview = byName.get('live_get_song_overview');
    expect(overview?.inputSchema.required ?? []).toEqual([]);

    // live_set_tempo requires `bpm`, published with its numeric bounds.
    const tempo = byName.get('live_set_tempo');
    expect(tempo?.inputSchema.required).toEqual(['bpm']);
    const bpm = (tempo?.inputSchema.properties as Record<string, Record<string, unknown>>).bpm;
    expect(bpm.type).toBe('number');
    expect(bpm.minimum).toBe(20);
    expect(bpm.maximum).toBe(999);

    // live_set_notes requires clipId + notes.
    const setNotes = byName.get('live_set_notes');
    expect(new Set(setNotes?.inputSchema.required)).toEqual(new Set(['clipId', 'notes']));
  });

  it('sets readOnlyHint on the reads and clears it on the writes', async () => {
    const { tools } = await conn.client.listTools();
    for (const tool of tools) {
      const expectedReadOnly = READ_TOOLS.has(tool.name);
      expect(tool.annotations?.readOnlyHint, `${tool.name} readOnlyHint`).toBe(expectedReadOnly);
    }
  });

  it('marks only the delete and clear tools destructive and every tool closed-world', async () => {
    const { tools } = await conn.client.listTools();
    for (const tool of tools) {
      expect(tool.annotations?.destructiveHint, `${tool.name} destructiveHint`).toBe(
        DESTRUCTIVE_TOOLS.has(tool.name),
      );
      expect(tool.annotations?.openWorldHint, `${tool.name} openWorldHint`).toBe(false);
    }
  });

  it('marks the setters idempotent and the create/insert tools non-idempotent', async () => {
    const { tools } = await conn.client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    // Setters: re-running lands the same state.
    for (const name of [
      'live_set_tempo',
      'live_set_track_props',
      'live_set_mixer',
      'live_set_chain_mixer',
      'live_set_notes',
      'live_set_param',
      'live_clear_arrangement_range',
      'live_set_clip_props',
      'live_set_audio_warp',
      'live_rename_scene',
      'live_rename_cue_point',
      'live_lock_to_scale',
      'live_gain_stage',
    ]) {
      expect(byName.get(name)?.annotations?.idempotentHint, `${name} idempotent`).toBe(true);
    }
    // Create, duplicate, insert and delete: each call changes the Set again (or fails stale).
    for (const name of [
      'live_create_track',
      'live_create_midi_clip',
      'live_create_arrangement_midi_clip',
      'live_create_arrangement_audio_clip',
      'live_create_session_audio_clip',
      'live_import_audio',
      'live_load_sample',
      'live_build_drum_kit',
      'live_build_drum_setup',
      'live_session_to_song',
      'live_clean_up_set',
      // Each call moves the notes again.
      'live_humanize',
      'live_make_variations',
      'live_double_part',
      'live_delete_clip',
      'live_insert_device',
      'live_duplicate_track',
      'live_create_scene',
      'live_duplicate_scene',
      'live_create_cue_point',
      'live_duplicate_device',
      'live_delete_track',
      'live_delete_scene',
      'live_delete_cue_point',
      'live_delete_device',
      // A batch may delete a clip, so a repeat can fail stale.
      'live_batch',
    ]) {
      expect(byName.get(name)?.annotations?.idempotentHint, `${name} not idempotent`).toBe(false);
    }
  });
});
