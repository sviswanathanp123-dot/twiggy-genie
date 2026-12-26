/*
 * Safe Mode: orders without a language model, for when the model is slow, down or out of quota.
 * It understands less, but it uses the same MCP tools, so every safety rule still applies.
 */
import { dishes } from '../catalog.js';
import type { Limits } from '../commerce.js';

export type CallTool = (name: string, args: Record<string, unknown>) =>
  Promise<{ ok: boolean; text: string; data?: any }>;

const VOCABULARY = new Set([...dishes.values()]
  .flatMap((d) => d.name.replace(/\(.*?\)/g, '').toLowerCase().split(/\s+/))
  .filter((w) => w && !['veg', 'bowl'].includes(w)));

const CUISINES: [RegExp, string][] = [
  [/chinese/, 'Chinese'], [/north indian/, 'North Indian'], [/south indian/, 'South Indian'],
  [/sea ?food/, 'Seafood'], [/dessert|sweet|meetha|inippu/, 'Desserts'],
  [/healthy|diet food/, 'Healthy'], [/street food|chaat/, 'Street Food'],
];

const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, oru: 1, rendu: 2, moonu: 3, naalu: 4, do: 2, teen: 3 };

function quantityIn(text: string): number | undefined {
  const digits = text.match(/(?:^|\bfor |\border |\bget |make it )(\d{1,2})\b(?!\s*(?:min|rs|rupee|₹|ke|kulla))/)?.[1];
  if (digits) return Number(digits);
  const word = text.match(/(?:\bfor |make it |^)(one|two|three|four|five|oru|rendu|moonu|naalu|do|teen)\b/)?.[1]
    ?? text.match(/\b(rendu|moonu|naalu)\b/)?.[1];
  return word ? NUMBERS[word] : undefined;
}

export interface Request {
  query?: string; cuisine?: string; minSpice?: number; maxSpice?: number;
  maxEta?: number; quantity?: number; usual: boolean; vague: boolean;
}

export function parse(message: string): Request {
  const text = message.toLowerCase();
  const avoided = /\b(?:no|without|allergic to)\s+\w+|\b\w+[ -](?:free|illama|venaam|vendam|nahi)\b/g;
  const words = text.replace(avoided, ' ').match(/[a-z]+/g) ?? [];
  const query = [...new Set(words.map((w) => (VOCABULARY.has(w) ? w : w.replace(/s$/, '')))
    .filter((w) => VOCABULARY.has(w)))].join(' ') || undefined;
  const cuisine = query ? undefined : CUISINES.find(([p]) => p.test(text))?.[1];
  const mild = /less spicy|not spicy|mild|light|kaaram kammi/.test(text);
  const spicy = !mild && /spicy|kaaram|kaara|teekha/.test(text);
  const eta = text.match(/(\d{2,3})\s*(?:min|nimisham)/)?.[1];
  const meal = /breakfast|lunch|dinner|snack|food|saapadu|sapadu|khana|jain|vegetarian|hungry|pasi/.test(text);
  return {
    query, cuisine, quantity: quantityIn(text),
    minSpice: spicy ? 4 : undefined, maxSpice: mild ? 2 : undefined,
    maxEta: eta ? Number(eta) : undefined,
    usual: /\busual\b|same as (?:before|last)|vazhakkam/.test(text),
    vague: !query && !cuisine && !spicy && !mild && !meal,
  };
}

const preview = async (call: CallTool): Promise<string> => {
  const result = await call('preview_order', {});
  if (!result.ok) return result.text.replace(/^\w+: /, '');
  const p = result.data;
  if (!p.confirmation_id) {
    return `${p.problems.join(' ')} To go higher, tell me a new budget, for example "budget ${p.total}".`;
  }
  const items = p.items.map((i: any) => `${i.quantity} x ${i.name}`).join(', ');
  return `${items} from ${p.restaurant_name}: ₹${p.total}, about ${p.eta_minutes} minutes. Reply yes to place it.`;
};

export async function planWithoutModel(message: string, limits: Limits, call: CallTool): Promise<string> {
  const ask = parse(message);
  const cart = (await call('view_cart', {})).data;

  if (ask.usual) {
    const last = (await call('get_order_history', {})).data?.orders[0];
    if (!last) return 'You have no earlier orders yet. What would you like to eat?';
    for (const [i, item] of last.items.entries()) {
      const added = await call('add_to_cart', { dish_id: item.dish_id, quantity: item.quantity, replace_cart: i === 0 });
      if (!added.ok) return added.text.replace(/^\w+: /, '');
    }
    return preview(call);
  }

  if (ask.vague) {
    if (ask.quantity && cart.items.length) {
      await call('update_cart_item', { dish_id: cart.items[0].dish_id, quantity: ask.quantity });
      return preview(call);
    }
    return 'What would you like: a dish, a cuisine, or something spicy, light or sweet?';
  }

  const filters = {
    query: ask.query, cuisine: ask.cuisine, min_spice: ask.minSpice, max_spice: ask.maxSpice,
    max_eta_minutes: ask.maxEta, max_price: limits.maxTotal,
  };
  const search = async (args: object) =>
    ((await call('search_dishes', JSON.parse(JSON.stringify(args)))).data?.results ?? []) as any[];

  // Prefer a dish whose full quantity fits the budget, not just one plate of it.
  const each = limits.maxTotal && Math.floor(limits.maxTotal / (ask.quantity ?? 1));
  let found = await search({ ...filters, max_price: each });
  if (!found.length) found = await search(filters);
  if (!found.length) {
    const [other] = await search({ max_price: limits.maxTotal });
    const wanted = ask.query ?? ask.cuisine ?? 'that';
    return `I cannot find ${wanted} that is safe for you within your limits.`
      + (other ? ` The closest safe choice is ${other.name} from ${other.restaurant_name}, ₹${other.price}. Name it if you want it.` : '');
  }
  const added = await call('add_to_cart', { dish_id: found[0].dish_id, quantity: ask.quantity ?? 1, replace_cart: true });
  return added.ok ? preview(call) : added.text.replace(/^\w+: /, '');
}
