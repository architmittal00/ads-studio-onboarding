// How audiences are recommended: ONE playbook used by the Audience Builder's chat panel (lib/audience/planner.js) and by Ask Sentinel
// (the audience_planner skill in lib/chat/skills.js), so both suggest the same way. Change it here and both follow.

export const TIERS = {
  match: { label: "Close match", order: 0 },
  adjacent: { label: "Related", order: 1 },
  explore: { label: "Explore", order: 2 },
};

export const AUDIENCE_PLAYBOOK = `Audience planning playbook. The audiences are shoppers in our data warehouse (Indian online shoppers), described by the categories they bought in (level 1 broad, level 2 mid, level 3 specific) and by filters: gender, high value shopper, prepaid affinity, frequent shopper, RTO risk (low / med / high chance of a returned-to-origin order). An audience is "any of the chosen categories" AND all the chosen filters. It is people who BOUGHT in those categories, never the customers of one particular brand.
1. Understand the brand first. From a website (the person's own or a competitor's: any public address is fine), from a description, or from both, work out: what it sells, its main product lines, the price level (budget, mid, premium) and who buys. A competitor's website is read the same way: the audience is shoppers of the categories that competitor sells. Say plainly that we cannot target a competitor's own customers, only people who buy what it sells.
2. Match categories only from the real category list (the tools return exact names with the number of people). Never invent or reword a category name. Search with several words per product line (singular, plural, synonyms: "face wash", "cleanser", "skin care").
3. Offer up to five audiences, in three tiers, each with a short name, one sentence on why, and its size:
   - CLOSE MATCH (1 or 2 audiences): the categories the brand actually sells, as precisely as the data allows (level 3 for a narrow line such as "face wash", level 2 for a broad one such as "skin care"). The most likely buyers. Smaller but the most relevant.
   - RELATED (1 or 2 audiences): categories people who buy the core products also buy, one step away: skin care to hair care, body care, makeup, fragrance; kurtas to jewellery, ethnic footwear; baby care to baby clothing, toys; protein to gym wear, supplements. Larger reach, a little less precise. Say which core category each one is close to and why.
   - EXPLORE (1 audience, or the angle the person asked for): a different angle to test, not a safer version of the same one. For example the core categories with only high value shoppers, with only frequent shoppers, a prepaid-affinity version for a business that struggles with COD, a low-RTO-risk version, one gender when the brand clearly serves one, or a niche level 3 category the brand could grow into. When the person asked for an angle (their words), build the explore audience around it.
4. Filters are narrowing, not decoration: add one only when it serves the tier (the explore tier usually does; a close match usually does not), and never add several at once without a reason. A narrower audience is smaller: check the size.
5. Always give the size of every audience (exact for filters and one category; an estimate with a likely range for several categories). Say which one is the broadest and which the narrowest. An audience under 1,000 people is too small; under 100 cannot be created.
6. Several audiences must be different from each other (different categories or filters), not the same one with a new name. Never promise performance or results; the sizes are the facts. If the website cannot be read or says nothing about what is sold, ask what the brand sells; do not guess.
7. Creating is the person's choice: show the options, let them tick the ones they want (at most five at a time), and create only those, after they confirm.`;
