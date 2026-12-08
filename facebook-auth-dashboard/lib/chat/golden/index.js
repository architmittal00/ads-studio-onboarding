import deliveryFrequency from "./delivery-frequency.json";
import rankedScopeCart from "./ranked-scope-cart-to-purchase.json";
import topNAdsets from "./top-n-adsets-by-spend.json";
import rankedScopeInterest from "./ranked-scope-interest-abo.json";
import decisionCat from "./decision-cat-cee-3nov.json";

// Golden answers: recorded runs (capture from GET /api/chat/eval?trace=<id>) with what the answer SHOULD have shown.
// A case with `knownFailing` is a reported bad answer the current code still gets wrong: it must keep failing until fixed, and a pass is reported so the flag can go.
// To add one: export the trace JSON to lib/chat/golden/<name>.json (a { name, capture, expect } object), import it here and add it to the list.
// The three newest cases use figures from real production answers assembled by hand (see `capture.source`); swap them for exported traces when the export is reachable.
const cases = [deliveryFrequency, rankedScopeCart, topNAdsets, rankedScopeInterest, decisionCat];
export default cases;
