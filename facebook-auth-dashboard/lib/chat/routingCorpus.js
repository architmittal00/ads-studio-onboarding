// A labelled bank of questions: for each, which wording-based skill should claim it (or null: none, the general path answers it).
// Every problem reported in a conversation is added here WITH paraphrases and counter-examples, so a fix is tested against the many ways the same thing is asked.
// Run by GET /api/chat/eval?checks=1 (check "routing corpus"); add rows here, never a one-off regex check.
export const ROUTING_CORPUS = [
 {
  "q": "What is the account-level blended cost per purchase and ROAS for 1–7 Dec 2026?",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "What was the blended cost per purchase for the week of 17–23 Nov 2026?",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "How did the blended cost per purchase move versus the previous week?",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "What was my ROAS last week?",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "How much did I spend in total over the last 14 days?",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "what's my overall CPA for the last 30 days",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "Tell me my total revenue from 24 Nov to 7 Dec",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "What is my blended ROAS?",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "Give me the account's CPM for the last 7 days",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "how many purchases did my account get in total last week",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "What was my total spend yesterday?",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "What is the overall CTR of my account for the past 7 days?",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "how much revenue did the whole account make last month",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "What were my account-level purchases between 1 Dec and 7 Dec?",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "what is my account ROAS for the last 21 days",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "Show me the blended CPA for the last 14 days",
  "expect": "account_metrics",
  "note": "reported"
 },
 {
  "q": "Which campaign has the best ROAS?",
  "expect": "ranking",
  "note": "plain ranking, read from the words"
 },
 {
  "q": "Why did my ROAS drop last week?",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "What does ROAS mean?",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "What is the ROAS of the Interest ABO campaign?",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "Show me my top 5 ad sets by spend in the last 14 days",
  "expect": "ranking",
  "note": "plain ranking, read from the words"
 },
 {
  "q": "What is the ROAS trend for iPhone over the last 30 days?",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "Which ad set drove the most reach?",
  "expect": "ranking",
  "note": "plain ranking, read from the words"
 },
 {
  "q": "Compare my CPA on iPhone versus Android",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "Explain blended cost per purchase",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "How is my ROAS by age group?",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "What was the ROAS by placement last week?",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "Which ads had the highest CTR yesterday?",
  "expect": "ranking",
  "note": "plain ranking, read from the words"
 },
 {
  "q": "Why is my cost per purchase high?",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "Is my frequency too high?",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "What is a good ROAS?",
  "expect": null,
  "note": "counter-example: not a plain account number"
 },
 {
  "q": "where does my most ads land on?",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "Which landing pages do my ads send traffic to?",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "Which landing page gets the most spend?",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "What URLs do my campaigns point to?",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "where do my ads land",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "Which pages do my ads send people to?",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "what is the top landing page for my ads",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "which landing page has the best ROAS for my ads",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "How many of my ads go to the homepage landing page?",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "Where do my campaigns send traffic?",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "What destination URLs are my ads using?",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "Which landing page do most of my ads use?",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "list the landing pages my ads link to",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "which url gets the most purchases from my ads",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "where are people landing after clicking my ads",
  "expect": "landing_pages",
  "note": "reported"
 },
 {
  "q": "Which placement do my ads show in most?",
  "expect": null,
  "note": "counter-example: placements, audits, explanations"
 },
 {
  "q": "Where do my ads appear on Instagram?",
  "expect": null,
  "note": "counter-example: placements, audits, explanations"
 },
 {
  "q": "Audit my landing page",
  "expect": null,
  "note": "counter-example: placements, audits, explanations"
 },
 {
  "q": "Why is my landing page converting badly?",
  "expect": null,
  "note": "counter-example: placements, audits, explanations"
 },
 {
  "q": "What does landing page mean?",
  "expect": null,
  "note": "counter-example: placements, audits, explanations"
 },
 {
  "q": "Review my website",
  "expect": null,
  "note": "counter-example: placements, audits, explanations"
 },
 {
  "q": "Which placement has the best CTR?",
  "expect": null,
  "note": "counter-example: placements, audits, explanations"
 },
 {
  "q": "Where are my ads shown?",
  "expect": null,
  "note": "counter-example: placements, audits, explanations"
 },
 {
  "q": "What are the best landing page practices for ecommerce?",
  "expect": null,
  "note": "counter-example: placements, audits, explanations"
 },
 {
  "q": "Improve my product page",
  "expect": null,
  "note": "counter-example: placements, audits, explanations"
 },
 {
  "q": "Which creatives inside the LAL CBO 21 October campaign have the worst cart-to-purchase rate?",
  "expect": "ranked_scope",
  "note": "reported"
 },
 {
  "q": "Which ads inside the Interest ABO 3 NOV campaign have the worst cart-to-purchase rate?",
  "expect": "ranked_scope",
  "note": "reported"
 },
 {
  "q": "Which ad sets in the Interest ABO campaign have the best ROAS?",
  "expect": "ranked_scope",
  "note": "reported"
 },
 {
  "q": "Which ads within the Interest ABO 3 NOV campaign have the lowest CTR?",
  "expect": "ranked_scope",
  "note": "reported"
 },
 {
  "q": "top 5 ads in the LAL CBO 21 September campaign by purchases",
  "expect": "ranked_scope",
  "note": "reported"
 },
 {
  "q": "Which creatives inside the Interest ABO 3 NOV campaign have the highest CPM?",
  "expect": "ranked_scope",
  "note": "reported"
 },
 {
  "q": "Which ad sets inside the LAL CBO campaign have the worst ROAS?",
  "expect": "ranked_scope",
  "note": "reported"
 },
 {
  "q": "Which ads under the ASC+ ABO 26June campaign have the most spend?",
  "expect": "ranked_scope",
  "note": "reported"
 },
 {
  "q": "worst ads in the Interest ABO 3 NOV campaign by cost per purchase",
  "expect": "ranked_scope",
  "note": "reported"
 },
 {
  "q": "Which creatives in the LAL CBO 21 October campaign have the best ROAS in the last 30 days?",
  "expect": "ranked_scope",
  "note": "reported"
 },
 {
  "q": "Which ads have the worst cart-to-purchase rate?",
  "expect": "cart_leak",
  "note": "counter-example: no scope named"
 },
 {
  "q": "Which campaign has the best ROAS?",
  "expect": "ranking",
  "note": "plain ranking, read from the words"
 },
 {
  "q": "Which creatives have the highest CTR?",
  "expect": "ranking",
  "note": "plain ranking, read from the words"
 },
 {
  "q": "Show the top 5 ads by spend",
  "expect": "ranking",
  "note": "plain ranking, read from the words"
 },
 {
  "q": "Which ad set drove the most reach?",
  "expect": "ranking",
  "note": "plain ranking, read from the words"
 },
 {
  "q": "best ad sets by ROAS",
  "expect": "ranking",
  "note": "plain ranking, read from the words"
 },
 {
  "q": "What are my worst campaigns?",
  "expect": "ranking",
  "note": "best / worst with no metric named means ROAS, the primary KPI"
 },
 {
  "q": "Should I pause prs_Jackets_pre_ces_CAT_cee_3Nov given its frequency is rising and CTR is falling?",
  "expect": "entity_decision",
  "note": "reported"
 },
 {
  "q": "should I scale the LAL CBO campaign",
  "expect": "entity_decision",
  "note": "reported"
 },
 {
  "q": "Should I stop the Interest ABO 3 NOV ad set?",
  "expect": "entity_decision",
  "note": "reported"
 },
 {
  "q": "Should I pause the \"AAA | Jackets | 3 Nov\" ad set?",
  "expect": "entity_decision",
  "note": "reported"
 },
 {
  "q": "Is it worth pausing the Interest ABO 3 NOV campaign?",
  "expect": "entity_decision",
  "note": "reported"
 },
 {
  "q": "Should I turn off prs_Jackets_pre_ces_Video_Hook_2_cee_6Nov?",
  "expect": "entity_decision",
  "note": "reported"
 },
 {
  "q": "Should I cut the budget of the LAL CBO 21 October campaign?",
  "expect": "entity_decision",
  "note": "reported"
 },
 {
  "q": "should i increase the budget on the Interest ABO 3 NOV campaign",
  "expect": "entity_decision",
  "note": "reported"
 },
 {
  "q": "Should I increase budget on my best performing campaign?",
  "expect": null,
  "note": "counter-example: no named item"
 },
 {
  "q": "Should I pause my worst ad?",
  "expect": null,
  "note": "counter-example: no named item"
 },
 {
  "q": "Should I move budget to Facebook?",
  "expect": null,
  "note": "counter-example: no named item"
 },
 {
  "q": "Should I be worried about frequency?",
  "expect": null,
  "note": "counter-example: no named item"
 },
 {
  "q": "Who is adding to cart but not buying: which device or campaign?",
  "expect": "cart_leak",
  "note": "reported"
 },
 {
  "q": "which ad sets have the worst ATC to purchase rate?",
  "expect": "cart_leak",
  "note": "reported"
 },
 {
  "q": "what is my cart abandonment by age?",
  "expect": "cart_leak",
  "note": "reported"
 },
 {
  "q": "Which campaigns have people adding to cart without buying?",
  "expect": "cart_leak",
  "note": "reported"
 },
 {
  "q": "what's my cart to purchase rate by placement",
  "expect": "cart_leak",
  "note": "reported"
 },
 {
  "q": "What's my total spend so far today?",
  "expect": "account_metrics",
  "note": "probe"
 },
 {
  "q": "what is my ROAS for the past 7 days",
  "expect": "account_metrics",
  "note": "probe"
 },
 {
  "q": "How is my blended CPA doing over the last 7 days?",
  "expect": "account_metrics",
  "note": "probe"
 },
 {
  "q": "what was the overall purchase count last week",
  "expect": "account_metrics",
  "note": "probe"
 },
 {
  "q": "total ad spend for the week of 1-7 Dec",
  "expect": "account_metrics",
  "note": "probe"
 },
 {
  "q": "what is the account-wide ROAS yesterday",
  "expect": "account_metrics",
  "note": "probe"
 },
 {
  "q": "What is the whole account's cost per purchase for the last 10 days?",
  "expect": "account_metrics",
  "note": "probe"
 },
 {
  "q": "How much revenue did we make in total last week?",
  "expect": "account_metrics",
  "note": "probe"
 },
 {
  "q": "Tell me the blended ROAS for 17 Nov to 23 Nov 2026",
  "expect": "account_metrics",
  "note": "probe"
 },
 {
  "q": "what were the account totals for spend and purchases yesterday",
  "expect": "account_metrics",
  "note": "probe"
 },
 {
  "q": "What is a healthy cost per purchase?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "What's a normal CTR for fashion?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "Is a 3x ROAS good?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "what should my target ROAS be",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "What is the average ROAS in the industry?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "How do I lower my cost per purchase?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "Which campaign had the lowest cost per purchase last week?",
  "expect": "ranking",
  "note": "plain ranking, read from the words"
 },
 {
  "q": "Show me ROAS by campaign for last week",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "What is the cost per purchase for the LAL campaign?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "How does cost per purchase differ by device?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "list my campaigns",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "How many ads do I have?",
  "expect": "count_items",
  "note": "probe counter-example"
 },
 {
  "q": "What is my budget?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "how many campaigns are active",
  "expect": "count_items",
  "note": "probe counter-example"
 },
 {
  "q": "Which links are my ads pointing to?",
  "expect": "landing_pages",
  "note": "probe"
 },
 {
  "q": "where does most of my ad traffic go",
  "expect": "landing_pages",
  "note": "probe"
 },
 {
  "q": "What pages are my ads linking to?",
  "expect": "landing_pages",
  "note": "probe"
 },
 {
  "q": "which collection page gets the most of my ad spend",
  "expect": "landing_pages",
  "note": "probe"
 },
 {
  "q": "Where do my top ads send people?",
  "expect": "landing_pages",
  "note": "probe"
 },
 {
  "q": "what are the destination pages for my campaigns",
  "expect": "landing_pages",
  "note": "probe"
 },
 {
  "q": "Which landing page do my best campaigns use?",
  "expect": "landing_pages",
  "note": "probe"
 },
 {
  "q": "url that most of my ads go to",
  "expect": "landing_pages",
  "note": "probe"
 },
 {
  "q": "Where do my ads run?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "Which platform gets the most impressions?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "where is my money going",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "Which placements drive the most purchases?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "How should I structure my landing page?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "What is the conversion rate of my landing page?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "Show me the page speed of my website",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "Which ads in the ASC+ CBO 26June campaign have the best ROAS?",
  "expect": "ranked_scope",
  "note": "probe"
 },
 {
  "q": "Which ad sets in the LAL CBO 21 September campaign spent the most?",
  "expect": "ranked_scope",
  "note": "probe"
 },
 {
  "q": "Show me the worst creatives inside the Interest ABO 3 NOV campaign by CTR",
  "expect": "ranked_scope",
  "note": "probe"
 },
 {
  "q": "Which ads in the LAL CBO 21 October campaign have the lowest cost per purchase?",
  "expect": "ranked_scope",
  "note": "probe"
 },
 {
  "q": "rank the ad sets inside the Interest ABO 3 NOV campaign by purchases",
  "expect": "ranked_scope",
  "note": "probe"
 },
 {
  "q": "Which ads inside the ASC+ ABO 26June campaign have the highest frequency?",
  "expect": "ranked_scope",
  "note": "probe"
 },
 {
  "q": "Should I pause the LAL CBO 21 September campaign?",
  "expect": "entity_decision",
  "note": "probe"
 },
 {
  "q": "Is it worth scaling the \"AAA | june 26\" ad set?",
  "expect": "entity_decision",
  "note": "probe"
 },
 {
  "q": "should I keep the Interest ABO 3 NOV campaign running",
  "expect": "entity_decision",
  "note": "probe"
 },
 {
  "q": "Should I raise the budget of the ASC+ CBO 26June campaign?",
  "expect": "entity_decision",
  "note": "probe"
 },
 {
  "q": "Should I kill prs_Jackets_pre_ces_Video_Hook_2_cee_6Nov?",
  "expect": "entity_decision",
  "note": "probe"
 },
 {
  "q": "Should I scale?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "Should I pause something?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "Should I use Advantage+?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "Should I run ads on weekends?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "Should I change my bid strategy?",
  "expect": null,
  "note": "probe counter-example"
 },
 {
  "q": "how many total ads were live this day?",
  "expect": "count_items",
  "note": "reported"
 },
 {
  "q": "How many ads were live on 8 Dec?",
  "expect": "count_items",
  "note": "reported"
 },
 {
  "q": "How many ad sets ran last week?",
  "expect": "count_items",
  "note": "reported"
 },
 {
  "q": "How many ads do I have running right now?",
  "expect": "count_items",
  "note": "reported"
 },
 {
  "q": "How many ads are live?",
  "expect": "count_items",
  "note": "reported"
 },
 {
  "q": "how many campaigns spent money yesterday",
  "expect": "count_items",
  "note": "reported"
 },
 {
  "q": "What is the number of active ad sets?",
  "expect": "count_items",
  "note": "reported"
 },
 {
  "q": "how many creatives were running last month",
  "expect": "count_items",
  "note": "reported"
 },
 {
  "q": "Which ads were live on 8 Dec?",
  "expect": null,
  "note": "counter-example: not a count of items"
 },
 {
  "q": "How many purchases did I get yesterday?",
  "expect": "account_metrics",
  "note": "counter-example: not a count of items"
 },
 {
  "q": "How many ads did I launch last week?",
  "expect": null,
  "note": "counter-example: not a count of items"
 },
 {
  "q": "how many ads should I run?",
  "expect": null,
  "note": "counter-example: not a count of items"
 },
 {
  "q": "How many orders did the Interest ABO campaign get?",
  "expect": null,
  "note": "counter-example: not a count of items"
 },
 {
  "q": "How many clicks did my ads get?",
  "expect": null,
  "note": "counter-example: not a count of items"
 },
 {
  "q": "How do I count conversions?",
  "expect": null,
  "note": "counter-example: not a count of items"
 },
 {
  "q": "what is the period you have considered here?",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "soo in the calculation where i asked you to calculate where does my most ads land on? sum of ads you showed isn't even 100. What is the gap then?",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "can you explain i didn't get it",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "how did you calculate that?",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "why only 120 ads?",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "which ads did you consider?",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "what do you mean?",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "I don't understand",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "explain that again simply",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "what is the gap?",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "the total doesn't add up",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "what date range did you use?",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "how was that counted?",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "can you break that down",
  "expect": "explain_previous",
  "note": "reported"
 },
 {
  "q": "What does ROAS mean?",
  "expect": null,
  "note": "counter-example: a concept, not the last answer"
 },
 {
  "q": "explain CPM",
  "expect": null,
  "note": "counter-example: a concept, not the last answer"
 },
 {
  "q": "Explain blended cost per purchase",
  "expect": null,
  "note": "counter-example: a concept, not the last answer"
 },
 {
  "q": "What is a good frequency?",
  "expect": null,
  "note": "counter-example: a concept, not the last answer"
 },
 {
  "q": "Can you explain how Meta's auction works?",
  "expect": null,
  "note": "counter-example: a concept, not the last answer"
 },
 {
  "q": "how do I calculate ROAS?",
  "expect": null,
  "note": "counter-example: a concept, not the last answer"
 },
 {
  "q": "what period is best for judging a campaign?",
  "expect": null,
  "note": "counter-example: a concept, not the last answer"
 },
 {
  "q": "Which ad set spent the most last week?",
  "expect": "ranking",
  "note": "plain ranking probes"
 },
 {
  "q": "which campaigns have the highest ROAS this week",
  "expect": "ranking",
  "note": "plain ranking probes"
 },
 {
  "q": "what are my top 3 campaigns by purchases",
  "expect": "ranking",
  "note": "plain ranking probes"
 },
 {
  "q": "Which ad had the lowest CPM yesterday?",
  "expect": "ranking",
  "note": "plain ranking probes"
 },
 {
  "q": "Which campaign got the most purchases in the last 14 days?",
  "expect": "ranking",
  "note": "plain ranking probes"
 },
 {
  "q": "show my worst 5 ad sets by ROAS",
  "expect": "ranking",
  "note": "plain ranking probes"
 },
 {
  "q": "Which creative drove the most reach last month?",
  "expect": "ranking",
  "note": "plain ranking probes"
 },
 {
  "q": "top 10 ads by spend for the last 7 days",
  "expect": "ranking",
  "note": "plain ranking probes"
 },
 {
  "q": "What is my best performing campaign?",
  "expect": null,
  "note": "counter-example: not a plain ranking"
 },
 {
  "q": "Which campaign should I scale?",
  "expect": null,
  "note": "counter-example: not a plain ranking"
 },
 {
  "q": "Which ad should I pause?",
  "expect": null,
  "note": "counter-example: not a plain ranking"
 },
 {
  "q": "Which ads are fatigued?",
  "expect": null,
  "note": "counter-example: not a plain ranking"
 },
 {
  "q": "Which campaign is the best for me?",
  "expect": null,
  "note": "counter-example: not a plain ranking"
 },
 {
  "q": "Which ad set has the highest ROAS by placement?",
  "expect": null,
  "note": "counter-example: not a plain ranking"
 },
 {
  "q": "Which campaign has the highest ROAS on iPhone?",
  "expect": null,
  "note": "counter-example: not a plain ranking"
 },
 {
  "q": "Which campaigns are these five ad sets in?",
  "expect": null,
  "note": "counter-example: not a plain ranking"
 }
];

// How a question relates to the answer before it. last: what the previous answer left behind (its items and its frame).
const CAMPAIGNS = { lastEntities: { level: "campaign", items: [{ name: "SR1201_Interest_ABO_3_NOV_2026" }, { name: "SR1201_LAL_CBO_21_October_2026" }] }, lastFrame: { slots: { metric: "cost_per_purchase", level: "campaign", last_n_days: 7 } } };
const ADSETS = { lastEntities: { level: "adset", items: [{ name: "AAA | june 26" }, { name: "Creative Testing | 17 Nov" }] }, lastFrame: { slots: { metric: "spend", level: "adset", last_n_days: 14 } } };
const ACCOUNT = { lastEntities: null, lastFrame: { slots: { metric: "roas", since: "2026-11-17", until: "2026-11-23" } } };
export const CONTEXT_CORPUS = [
  { last: CAMPAIGNS, q: "How did the blended cost per purchase move versus the previous week?", expect: "switch" },
  { last: CAMPAIGNS, q: "and what is it for the whole account?", expect: "switch" },
  { last: CAMPAIGNS, q: "What is the overall ROAS across my account?", expect: "switch" },
  { last: CAMPAIGNS, q: "Which ads have the worst CTR?", expect: "switch" },
  { last: CAMPAIGNS, q: "Which ad sets drove the most reach?", expect: "switch" },
  { last: CAMPAIGNS, q: "How is prs_Jackets_pre_ces_CAT_cee_3Nov doing?", expect: "switch" },
  { last: CAMPAIGNS, q: "Which campaigns are these two campaigns sitting inside?", expect: "continue" },
  { last: CAMPAIGNS, q: "how are they performing now?", expect: "continue" },
  { last: CAMPAIGNS, q: "what about the first one?", expect: "continue" },
  { last: CAMPAIGNS, q: "and what about CTR?", expect: "continue" },
  { last: CAMPAIGNS, q: "same for the last 30 days", expect: "continue" },
  { last: CAMPAIGNS, q: "Why is that one so expensive?", expect: "continue" },
  { last: CAMPAIGNS, q: "Which creatives have the worst frequency this month?", expect: "switch" },
  { last: CAMPAIGNS, q: "What does CPM mean?", expect: "fresh" },
  { last: ADSETS, q: "Which campaigns are these ad sets inside?", expect: "continue" },
  { last: ADSETS, q: "What is my blended spend for the account last week?", expect: "switch" },
  { last: ADSETS, q: "Which campaign had the lowest cost per purchase that week?", expect: "switch" },
  { last: ACCOUNT, q: "Which campaign had the lowest cost per purchase that week?", expect: "continue" },
  { last: ACCOUNT, q: "and the previous week?", expect: "continue" },
  { last: ACCOUNT, q: "what about ROAS for that period?", expect: "continue" },
  { last: ACCOUNT, q: "Show me my top 5 ad sets by spend", expect: "fresh" },
  { last: { lastEntities: null, lastFrame: null }, q: "Which campaign has the best ROAS?", expect: "fresh" },
];

// Periods written in a question, and the end of a ranking the words ask for.
export const PERIOD_CORPUS = [
  { q: "pichle 7 din ka ROAS kya tha?", days: 7 }, { q: "pichle hafte ka spend kitna tha", days: 7 },
  { q: "What was my ROAS in November?", dates: ["2026-11-01", "2026-11-30"] }, { q: "and December so far?", dates: ["2026-12-01", "2026-12-09"] }, { q: "spend in October 2025", dates: ["2025-10-01", "2025-10-31"] },
  { q: "Which ad sets were created since 10 Nov?", dates: ["2026-11-10", "2026-12-09"] }, { q: "I may pause it", days: null }, { q: "Interest_ABO_3_NOV_2026 campaign", days: null },
  { q: "over the last 7 days", days: 7 }, { q: "in the past two weeks", days: 14 }, { q: "for the last fortnight", days: 14 }, { q: "last month", days: 30 },
  { q: "past 3 weeks", days: 21 }, { q: "last week", days: 7 }, { q: "yesterday", days: 1 }, { q: "for the last quarter", days: 90 },
  { q: "so far this month", days: 8, today: "2026-12-09" }, { q: "which campaigns created 3 Nov have the best ROAS", days: null }, { q: "Interest ABO 3 NOV campaign", days: null },
  { q: "from 24 Nov to 7 Dec", dates: ["2026-11-24", "2026-12-07"] }, { q: "for 1–7 Dec 2026", dates: ["2026-12-01", "2026-12-07"] },
  { q: "between 17 and 23 Nov", dates: ["2026-11-17", "2026-11-23"] }, { q: "the week of 17–23 Nov 2026", dates: ["2026-11-17", "2026-11-23"] }, { q: "from 28 Nov to 3 Dec", dates: ["2026-11-28", "2026-12-03"] },
];
export const ORDER_CORPUS = [
  { q: "Which campaign had the lowest cost per purchase?", metric: "cost_per_purchase", expect: "bottom" }, { q: "which campaign has the best CPA", metric: "cost_per_purchase", expect: "bottom" },
  { q: "Which campaign has the worst cost per purchase?", metric: "cost_per_purchase", expect: "top" }, { q: "highest CPM ad set", metric: "cpm", expect: "top" },
  { q: "Which campaign has the best ROAS?", metric: "roas", expect: "top" }, { q: "worst ROAS campaigns", metric: "roas", expect: "bottom" },
  { q: "cheapest campaigns by CPM", metric: "cpm", expect: "bottom" }, { q: "which ad set has the lowest frequency", metric: "frequency", expect: "bottom" },
  { q: "the top 5 campaigns by spend", metric: "spend", expect: "top" }, { q: "least spend ad sets", metric: "spend", expect: "bottom" },
];
