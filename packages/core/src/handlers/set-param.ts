/**
 * Resolve a `live_set_param` request to the number to write.
 *
 * A parameter can be set three ways: an explicit `value`, a `label` of a quantized
 * parameter (matched against its `valueItems`), or `reset: true` (its `defaultValue`).
 * Exactly one must be given. The label and reset forms need the parameter's current
 * snapshot, so they read it through {@link LiveBridge.getParam} first; that read is a
 * pure read, so it belongs BEFORE any transaction. The write itself stays
 * {@link LiveBridge.setParam}, so range checking and the single undo step are unchanged.
 */

import type { DeviceParamInfo } from '../dtos.js';
import { badInput } from '../errors.js';
import type { ParamId } from '../ids.js';
import type { LiveBridge } from '../live-bridge.js';

/** The three mutually exclusive ways to say what a parameter should become. */
export interface ParamTarget {
  readonly value?: number | undefined;
  readonly label?: string | undefined;
  readonly reset?: boolean | undefined;
}

/** Throw `BAD_INPUT` unless exactly one of value, label, reset (true) is present. */
export function assertOneParamTarget(target: ParamTarget): void {
  const given = [
    target.value !== undefined,
    target.label !== undefined,
    target.reset === true,
  ].filter(Boolean).length;
  if (given !== 1) {
    throw badInput(
      'Give exactly one of value, label or reset.',
      'Use value for a number, label for a quantized parameter, or reset: true for its default.',
    );
  }
}

/** Case- and whitespace-insensitive label key. */
function labelKey(label: string): string {
  return label.trim().toLowerCase();
}

/**
 * Map a label to the parameter value. Only done when the mapping is unambiguous: the
 * parameter is quantized, `min` and `max` are integers, and there is exactly one item
 * per integer in `min..max`. Then label index `i` is value `min + i`. Anything else
 * (items that do not span the range, a normalised 0..1 range, fractional bounds) is
 * refused, because the SDK does not say how an item index relates to the value and a
 * guess would silently write the wrong value.
 */
export function labelToValue(param: DeviceParamInfo, label: string): number {
  const items = param.valueItems;
  if (param.isQuantized && (items === undefined || items.length === 0)) {
    throw badInput(
      `Parameter "${param.name}" is quantized but reports no labels.`,
      `Set it with a number between ${String(param.min)} and ${String(param.max)} using value.`,
    );
  }
  if (!param.isQuantized || items === undefined) {
    throw badInput(
      `Parameter "${param.name}" is not a labelled (quantized) parameter.`,
      `Set it with a number between ${String(param.min)} and ${String(param.max)} using value.`,
    );
  }
  if (
    !Number.isInteger(param.min) ||
    !Number.isInteger(param.max) ||
    items.length !== param.max - param.min + 1
  ) {
    throw badInput(
      `Parameter "${param.name}" has ${String(items.length)} labels but its range is ${String(param.min)}..${String(param.max)}, so the labels cannot be mapped to values safely.`,
      `Set it with a number between ${String(param.min)} and ${String(param.max)} using value.`,
    );
  }
  const wanted = labelKey(label);
  const index = items.findIndex((item) => labelKey(item) === wanted);
  if (index < 0) {
    throw badInput(
      `"${label}" is not a label of parameter "${param.name}".`,
      `Valid labels: ${items.map((item) => `"${item}"`).join(', ')}.`,
    );
  }
  return param.min + index;
}

/**
 * The number to write for `target`, given the parameter's current snapshot, checked
 * against the parameter's own range. Pure: used by batch validation, which reads the
 * snapshot first and must reject an out-of-range write before the transaction opens.
 */
export function valueForTarget(param: DeviceParamInfo, target: ParamTarget): number {
  assertOneParamTarget(target);
  const value =
    target.value !== undefined
      ? target.value
      : target.label !== undefined
        ? labelToValue(param, target.label)
        : param.defaultValue;
  if (!Number.isFinite(value) || value < param.min || value > param.max) {
    throw badInput(
      `Value ${String(value)} is outside the parameter range ${String(param.min)}..${String(param.max)}.`,
    );
  }
  return value;
}

/** Resolve a {@link ParamTarget} to the number to write (reads the param when needed). */
export async function resolveParamValue(
  bridge: LiveBridge,
  paramId: ParamId,
  target: ParamTarget,
): Promise<number> {
  assertOneParamTarget(target);
  if (target.value !== undefined) return target.value;
  const param = await bridge.getParam(paramId);
  if (target.label !== undefined) return labelToValue(param, target.label);
  return param.defaultValue;
}

/** Resolve then write: one `setParam`, one undo step. */
export async function runSetParam(
  bridge: LiveBridge,
  paramId: ParamId,
  target: ParamTarget,
): Promise<DeviceParamInfo> {
  const value = await resolveParamValue(bridge, paramId, target);
  return bridge.setParam(paramId, value);
}
