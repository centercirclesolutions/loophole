/**
 * Set Janitor context-menu command.
 *
 * Registers `"Clean Up Set…"` on the `"Scene"` scope, reads the whole Set, runs the
 * pure-core {@link detectIssues} to build the checklist (destructive deletes off by
 * default), shows the grouped checklist modal, parses `{ chosenIssueIds }`, and calls
 * the pure-core {@link runSetJanitor} with the chosen ids. Value changes share one
 * undo entry when present; every structural deletion creates its own undo entry.
 *
 * Why a preview read here: the checklist must list the issues BEFORE the user picks,
 * but {@link runSetJanitor} re-detects internally and applies by chosen issue id. The
 * id scheme is content-derived and deterministic (`"<kind>:<target>"`, see
 * `transforms/janitor.ts`), so the ids shown in the modal round-trip exactly to the
 * ids the handler regenerates on its own second read. This command therefore
 * lists the issues from {@link readSetForJanitor} (the read the handler does), shows the
 * checklist, and forwards the chosen ids; it does not re-implement the fix logic.
 *
 * SDK-facing; CI-excluded; typechecked locally via `tsconfig.live.json`.
 */

import type { ExtensionContext } from '@ableton-extensions/sdk';
import {
  detectIssues,
  type Issue,
  type LiveBridge,
  readSetForJanitor,
  runSetJanitor,
} from '@othmanadi/loophole-core';
import type { V } from '../adapter/resolver.js';
import { TEMPLATES, dialogUrl } from '../webviews/index.js';
import { dispatchSetJanitorModal } from './modal-validation.js';
import { runCommand } from './support.js';

const COMMAND_ID = 'loophole.janitor.run';
const LABEL = 'Clean Up Set…';
const DIALOG_WIDTH = 560;
const DIALOG_HEIGHT = 460;

/** One issue row the modal renders (id + kind for grouping + a human detail line). */
interface IssueRow {
  readonly id: string;
  readonly kind: string;
  readonly detail: string;
}

/**
 * Register the Set Janitor command + its context-menu action.
 *
 * @param api the live SDK context.
 * @param bridge the real {@link LiveBridge} adapter.
 */
export function register(api: ExtensionContext<V>, bridge: LiveBridge): void {
  api.commands.registerCommand(COMMAND_ID, () => {
    void runCommand(LABEL, () => handle(api, bridge));
  });
  void api.ui.registerContextMenuAction('Scene', LABEL, COMMAND_ID);
}

/**
 * Read the Set, detect issues, show the checklist, then apply the chosen fixes via
 * {@link runSetJanitor}, which re-detects and matches the same deterministic issue keys.
 */
async function handle(api: ExtensionContext<V>, bridge: LiveBridge): Promise<void> {
  // No complete verified Live palette is available here, so color diagnosis stays
  // disabled. Supplying the core's small reference list would create false positives.
  const issues = detectIssues(readSetForJanitor(bridge));
  const rows: IssueRow[] = issues.map(toIssueRow);

  const url = dialogUrl(TEMPLATES.setJanitor, { issues: rows });
  await dispatchSetJanitorModal(
    await api.ui.showModalDialog(url, DIALOG_WIDTH, DIALOG_HEIGHT),
    rows.map((row) => row.id),
    async (chosenIssueIds) => {
      await runSetJanitor(bridge, { chosenIssueIds });
    },
  );
}

/** Project an {@link Issue} to the minimal row the modal needs. */
function toIssueRow(issue: Issue): IssueRow {
  return { id: issue.id, kind: issue.kind, detail: issue.detail };
}
