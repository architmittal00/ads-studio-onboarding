import decide from "./decide_pause_or_scale";
import rank from "./rank_in_scope";

// The declarative skills. Add one by creating its file here and listing it: the registry feeds the writer brief, the widgets, the plan, the follow-ups and the checks.
export const SPECS = [decide, rank];
const byIntent = new Map(SPECS.map((s) => [s.intent, s]));
/** The skill that owns an intent, or undefined. */
export const specFor = (intent) => byIntent.get(intent);
