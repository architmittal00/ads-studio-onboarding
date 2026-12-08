import decide from "./decide_pause_or_scale";
import rank from "./rank_in_scope";
import topN from "./top_n_lookup";
import accountMetrics from "./account_metrics";
import landing from "./landing_pages";
import countItems from "./count_items";
import explainPrevious from "./explain_previous";
import entityMetrics from "./entity_metrics";
import entityCompare from "./entity_compare";
import metricTrend from "./metric_trend";
import recall from "./recall";

// The declarative skills. Add one by creating its file here and listing it: the registry feeds the writer brief, the widgets, the plan, the follow-ups and the checks.
export const SPECS = [decide, rank, topN, accountMetrics, landing, countItems, explainPrevious, entityMetrics, entityCompare, metricTrend, recall];
const byIntent = new Map(SPECS.map((s) => [s.intent, s]));
/** The skill that owns an intent, or undefined. */
export const specFor = (intent) => byIntent.get(intent);
