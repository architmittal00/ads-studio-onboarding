import deliveryFrequency from "./delivery-frequency.json";
import rankedScope from "./ranked-scope-cart-to-purchase.json";

// Golden answers: recorded real runs (capture from GET /api/chat/eval?trace=<id>) with what the answer SHOULD have shown.
// A case with `knownFailing` is a reported bad answer the current code still gets wrong: it must keep failing until fixed, and a pass is reported so the flag can go.
// To add one: export the trace JSON to lib/chat/golden/<name>.json (a { name, capture, expect } object), import it here and add it to the list.
const cases = [deliveryFrequency, rankedScope];
export default cases;
