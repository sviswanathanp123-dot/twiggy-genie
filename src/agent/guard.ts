import type { Limits } from '../commerce.js';

/*
 * Rules read from the user's own words and enforced in code, so they hold even if
 * the model forgets them. They only ever make ordering stricter.
 */
const ALLERGEN_WORDS = 'peanuts?|groundnuts?|dairy|milk|lactose|gluten|wheat|eggs?|soya?|shellfish|prawns?|shrimp'
  + '|tree[ _-]?nuts?|nuts?|cashews?|almonds?|walnuts?|pistachios?';

const AVOIDANCE = [
  new RegExp(`\\b(?:no|without|avoid|allergic to|allergy to)\\s+(?:any\\s+)?(${ALLERGEN_WORDS})\\b`, 'g'),
  new RegExp(`\\b(${ALLERGEN_WORDS})[ -](?:free|allergy)\\b`, 'g'),
  new RegExp(`\\b(${ALLERGEN_WORDS})\\s+(?:nahi|mat|illama|venaam|vendam)\\b`, 'g'), // "peanut nahi", "peanut illama"
];

const BUDGET = [
  /(?:under|below|within|less than|max(?:imum)?|budget(?: of| is| to)?|upto|up to)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b(?!\s*(?:min|km))/,
  /(?:₹|rs\.?)?\s*(\d{2,6})\s*(?:rupees?\s*)?(?:ke andar|se kam|tak|kulla|ulla)\b/,
];

export function readLimits(message: string, previous: Limits): Limits {
  const text = message.toLowerCase();
  const allergens = new Set(previous.allergens);
  for (const pattern of AVOIDANCE) {
    for (const match of text.matchAll(pattern)) allergens.add(match[1]!);
  }
  const budget = BUDGET.map((p) => text.match(p)?.[1]).find(Boolean);
  return { allergens: [...allergens], maxTotal: budget ? Number(budget) : previous.maxTotal };
}

const YES = /^\s*(?:(?:yes|yeah|yep|aama|aamam|sari|seri|pannunga|order pannu|order pannunga|haan|haanji|ha|ok|okay|sure|confirm|confirmed|go ahead|do it|place it|place the order|order it|kar do|order kar do)(?:[\s,]+(?:please|yes|aama|pannunga|order pannu|order pannunga|haan|confirm|go ahead|place (?:it|the order)|order it|kar do))*)\s*[.!]*\s*$/i;

/** Deliberately strict: "yes but make it two" is an edit, not a confirmation. */
export const isClearYes = (message: string) => YES.test(message);
