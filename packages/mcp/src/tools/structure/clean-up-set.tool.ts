/**
 * `live_clean_up_set` (write, destructive).
 *
 * The extension's "Clean Up Set…" command as a tool: without issueIds it lists what it finds
 * and writes nothing; with them it applies those fixes through core's {@link runSetJanitor}.
 */

import { z } from 'zod';

import {
  type Issue,
  badInput,
  detectIssues,
  readSetForJanitor,
  runSetJanitor,
} from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';

const IssueIdInput = z
  .string()
  .regex(/^(emptyTrack|placeholderName|loopOverrun):lhref_[a-z]+_[A-Za-z0-9_-]{16,128}$/)
  .describe('An issueId from a live_clean_up_set call without fixes');

const inputSchema = z
  .object({
    fixes: z
      .array(
        z
          .object({
            issueId: IssueIdInput,
            name: z
              .string()
              .trim()
              .min(1)
              .max(200)
              .optional()
              .describe('New name for a placeholderName issue (default: its suggestedName)'),
          })
          .strict(),
      )
      .min(1)
      .max(256)
      .refine((fixes) => new Set(fixes.map((fix) => fix.issueId)).size === fixes.length, {
        message: 'Give each issueId once',
      })
      .optional()
      .describe('The issues to fix. Omit to only list the issues.'),
  })
  .strict();

const FIX_OF: Readonly<Record<Issue['kind'], string | null>> = {
  emptyTrack: 'delete the track',
  placeholderName: 'rename',
  offPaletteColor: null,
  loopOverrun: null,
};

const row = (issue: Issue) => ({
  issueId: issue.id,
  kind: issue.kind,
  targetKind: issue.targetKind,
  ...(issue.targetKind === 'track' ? { trackId: issue.target } : { clipId: issue.target }),
  detail: issue.detail,
  fix: FIX_OF[issue.kind],
  ...(issue.suggestedName === undefined ? {} : { suggestedName: issue.suggestedName }),
});

export const cleanUpSetTool = defineTool({
  name: 'live_clean_up_set',
  title: 'Clean up the Set',
  description:
    'Find untidy things in the Set and fix the ones you choose, as the "Clean Up Set…" scene menu command ' +
    'does. Call it without fixes first: it lists the issues and writes nothing. Kinds: emptyTrack (no clips, ' +
    'take lane clips or devices, and not a group; the fix DELETES the track, including its routing and mixer ' +
    'settings), placeholderName (a track or clip still named like "1-MIDI" or "Audio 3"; the fix renames it) ' +
    'and loopOverrun (content runs past the loop end; reported only, the SDK cannot fix it). Then show the ' +
    'user the deletions and pass the chosen issues in fixes, with a better name where you have one. An empty ' +
    'track may still be in use, for example for recording or as a routing target, so delete only what the user ' +
    'agreed to. Every chosen issue must still be present or nothing is written. Renames run in one ' +
    'transaction, then each track is deleted in its own; if Live refuses one, the earlier fixes stay.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const issues = detectIssues(readSetForJanitor(bridge));
    if (args.fixes === undefined) {
      return ok(
        { issueCount: issues.length, issues: issues.map(row), applied: 0 },
        `Found ${String(issues.length)} issue(s); nothing was written.`,
      );
    }
    const byId = new Map(issues.map((issue) => [issue.id, issue]));
    const chosen = args.fixes.map(({ issueId, name }) => {
      const issue = byId.get(issueId);
      if (issue === undefined) {
        throw badInput(
          `${issueId} is not an issue in the Set now. Nothing was changed.`,
          'Call live_clean_up_set without fixes and choose from the new list.',
        );
      }
      if (FIX_OF[issue.kind] === null) {
        throw badInput(`${issueId} has no automatic fix. Nothing was changed.`, 'Fix it in Live.');
      }
      if (name !== undefined && issue.kind !== 'placeholderName') {
        throw badInput(
          `${issueId} is not a naming issue, so it takes no name. Nothing was changed.`,
        );
      }
      return issue;
    });
    const names = new Map(
      args.fixes.flatMap(({ issueId, name }) => (name === undefined ? [] : [[issueId, name]])),
    );
    const { applied } = await runSetJanitor(bridge, {
      chosenIssueIds: chosen.map((issue) => issue.id),
      names,
    });
    const deleted = chosen.filter((issue) => issue.kind === 'emptyTrack').length;
    const left = detectIssues(readSetForJanitor(bridge));
    return ok(
      {
        applied,
        renamedCount: applied - deleted,
        deletedTrackCount: deleted,
        issueCount: left.length,
        issues: left.map(row),
      },
      `Renamed ${String(applied - deleted)} and deleted ${String(deleted)} track(s); ${String(left.length)} issue(s) left.`,
    );
  },
});
