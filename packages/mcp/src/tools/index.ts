/**
 * The tool collection: an EXPLICIT list of every tool module.
 *
 * Explicit imports (no glob, no directory scan) so the bundler can see every
 * tool statically and tree-shaking / esbuild never drops one.
 * Adding a tool means importing it here and adding it to {@link collectTools}.
 *
 * `registerTool` is re-exported so `server.ts` has a single import site for the
 * registration machinery.
 */

import type { ToolModule } from './registry.js';

import { getSongOverviewTool } from './song/get-overview.tool.js';
import { getSetReportTool } from './song/get-set-report.tool.js';
import { findTrackTool } from './song/find-track.tool.js';
import { setTempoTool } from './song/set-tempo.tool.js';
import { createTrackTool } from './song/create-track.tool.js';
import { listClipsTool } from './clips/list-clips.tool.js';
import { getNotesTool } from './clips/get-notes.tool.js';
import { setNotesTool } from './clips/set-notes.tool.js';
import { humanizeTool } from './clips/humanize.tool.js';
import { lockToScaleTool } from './clips/lock-to-scale.tool.js';
import { makeVariationsTool } from './clips/make-variations.tool.js';
import { doublePartTool } from './clips/double-part.tool.js';
import { createMidiClipTool } from './clips/create-midi-clip.tool.js';
import { deleteClipTool } from './clips/delete-clip.tool.js';
import { getClipTool } from './clips/get-clip.tool.js';
import { setClipPropsTool } from './clips/set-clip-props.tool.js';
import { createArrangementAudioClipTool } from './audio/create-arrangement-audio-clip.tool.js';
import { createSessionAudioClipTool } from './audio/create-session-audio-clip.tool.js';
import { loadSampleTool } from './audio/load-sample.tool.js';
import { buildDrumKitTool } from './audio/build-drum-kit.tool.js';
import { buildDrumSetupTool } from './audio/build-drum-setup.tool.js';
import { importAudioTool } from './audio/import-audio.tool.js';
import { setAudioWarpTool } from './audio/set-audio-warp.tool.js';
import { createArrangementMidiClipTool } from './arrangement/create-arrangement-midi-clip.tool.js';
import { clearArrangementRangeTool } from './arrangement/clear-arrangement-range.tool.js';
import { sessionToSongTool } from './arrangement/session-to-song.tool.js';
import { setTrackPropsTool } from './tracks/set-track-props.tool.js';
import { setParamTool } from './devices/set-param.tool.js';
import { listDevicesTool } from './devices/list-devices.tool.js';
import { getDeviceParamsTool } from './devices/get-device-params.tool.js';
import { insertDeviceTool } from './devices/insert-device.tool.js';
import { getChainMixerTool } from './chains/get-chain-mixer.tool.js';
import { setChainMixerTool } from './chains/set-chain-mixer.tool.js';
import { getMixerTool } from './mixer/get-mixer.tool.js';
import { setMixerTool } from './mixer/set-mixer.tool.js';
import { gainStageTool } from './mixer/gain-stage.tool.js';
import { duplicateTrackTool } from './structure/duplicate-track.tool.js';
import { deleteTrackTool } from './structure/delete-track.tool.js';
import { cleanUpSetTool } from './structure/clean-up-set.tool.js';
import { listScenesTool } from './structure/list-scenes.tool.js';
import { createSceneTool } from './structure/create-scene.tool.js';
import { duplicateSceneTool } from './structure/duplicate-scene.tool.js';
import { deleteSceneTool } from './structure/delete-scene.tool.js';
import { renameSceneTool } from './structure/rename-scene.tool.js';
import { listCuePointsTool } from './structure/list-cue-points.tool.js';
import { createCuePointTool } from './structure/create-cue-point.tool.js';
import { renameCuePointTool } from './structure/rename-cue-point.tool.js';
import { deleteCuePointTool } from './structure/delete-cue-point.tool.js';
import { deleteDeviceTool } from './structure/delete-device.tool.js';
import { duplicateDeviceTool } from './structure/duplicate-device.tool.js';
import { batchTool } from './batch/batch.tool.js';
import { renderTrackTool } from './render/render-track.tool.js';
import { analyzeTrackLoudnessTool } from './render/analyze-track-loudness.tool.js';
import { getEnvironmentTool } from './song/get-environment.tool.js';
import { listTakeLanesTool } from './takes/list-take-lanes.tool.js';
import { createTakeLaneTool } from './takes/create-take-lane.tool.js';
import { renameTakeLaneTool } from './takes/rename-take-lane.tool.js';
import { createTakeLaneMidiClipTool } from './takes/create-take-lane-midi-clip.tool.js';
import { createTakeLaneAudioClipTool } from './takes/create-take-lane-audio-clip.tool.js';
import { listTracksTool } from './tracks/list-tracks.tool.js';
import { getLastSelectionTool } from './selection/get-last-selection.tool.js';

export { registerTool } from './registry.js';

/**
 * All Loophole Bridge tools, in a stable order (reads first, then writes,
 * grouped by domain). `buildServer` registers each one.
 */
export function collectTools(): readonly ToolModule[] {
  return [
    // reads
    getSongOverviewTool,
    getSetReportTool,
    listTracksTool,
    getEnvironmentTool,
    listTakeLanesTool,
    findTrackTool,
    listClipsTool,
    getNotesTool,
    getClipTool,
    listDevicesTool,
    getDeviceParamsTool,
    getMixerTool,
    getChainMixerTool,
    listScenesTool,
    listCuePointsTool,
    analyzeTrackLoudnessTool,
    getLastSelectionTool,
    // writes
    setTempoTool,
    setTrackPropsTool,
    setMixerTool,
    setChainMixerTool,
    gainStageTool,
    setNotesTool,
    humanizeTool,
    lockToScaleTool,
    makeVariationsTool,
    doublePartTool,
    createTrackTool,
    duplicateTrackTool,
    deleteTrackTool,
    createSceneTool,
    duplicateSceneTool,
    renameSceneTool,
    deleteSceneTool,
    createCuePointTool,
    renameCuePointTool,
    deleteCuePointTool,
    createMidiClipTool,
    createArrangementMidiClipTool,
    createArrangementAudioClipTool,
    createSessionAudioClipTool,
    createTakeLaneTool,
    renameTakeLaneTool,
    createTakeLaneMidiClipTool,
    createTakeLaneAudioClipTool,
    importAudioTool,
    setAudioWarpTool,
    loadSampleTool,
    buildDrumKitTool,
    buildDrumSetupTool,
    clearArrangementRangeTool,
    sessionToSongTool,
    cleanUpSetTool,
    deleteClipTool,
    setClipPropsTool,
    setParamTool,
    insertDeviceTool,
    duplicateDeviceTool,
    deleteDeviceTool,
    renderTrackTool,
    batchTool,
  ];
}
