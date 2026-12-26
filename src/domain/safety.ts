import type { CartLine, Dish, Profile } from './types.js';

// Different words people and menus use for the same allergen.
const ALIASES: Record<string, string> = {
  peanuts: 'peanut', groundnut: 'peanut', groundnuts: 'peanut',
  milk: 'dairy', lactose: 'dairy',
  wheat: 'gluten',
  eggs: 'egg',
  soya: 'soy', soybean: 'soy',
  'tree nut': 'tree_nut', 'tree nuts': 'tree_nut', 'tree-nut': 'tree_nut', 'tree-nuts': 'tree_nut', tree_nuts: 'tree_nut',
  cashew: 'tree_nut', cashews: 'tree_nut', almond: 'tree_nut', almonds: 'tree_nut',
  walnut: 'tree_nut', walnuts: 'tree_nut', pistachio: 'tree_nut', pistachios: 'tree_nut',
  prawn: 'shellfish', prawns: 'shellfish', shrimp: 'shellfish',
};

// "nuts" is ambiguous, so it blocks both kinds.
const GROUPS: Record<string, string[]> = {
  nut: ['peanut', 'tree_nut'],
  nuts: ['peanut', 'tree_nut'],
};

export function normaliseAllergens(raw: string[]): Set<string> {
  const out = new Set<string>();
  for (const value of raw) {
    const key = value.trim().toLowerCase();
    if (!key) continue;
    for (const name of GROUPS[key] ?? [ALIASES[key] ?? key]) out.add(name);
  }
  return out;
}

export interface Violation {
  code: 'ALLERGEN' | 'ALLERGEN_UNKNOWN' | 'DIET' | 'BUDGET';
  message: string;
  dishId?: string;
}

function breaksDiet(dish: Dish, profile: Profile): boolean {
  const hasEgg = dish.food === 'egg' || normaliseAllergens(dish.allergens ?? []).has('egg');
  switch (profile.diet) {
    case 'nonveg': return false;
    case 'eggetarian': return dish.food === 'nonveg';
    case 'veg': return dish.food !== 'veg' || hasEgg;
    case 'jain': return dish.food !== 'veg' || hasEgg || !dish.jainFriendly;
  }
}

export function checkDish(dish: Dish, profile: Profile): Violation[] {
  const found: Violation[] = [];
  const avoid = normaliseAllergens(profile.allergens);

  if (avoid.size > 0 && dish.allergens === null) {
    found.push({ code: 'ALLERGEN_UNKNOWN', dishId: dish.id,
      message: `${dish.name} has no allergen information, so it cannot be cleared for you.` });
  }
  const hits = [...normaliseAllergens(dish.allergens ?? [])].filter((a) => avoid.has(a));
  if (hits.length) {
    found.push({ code: 'ALLERGEN', dishId: dish.id,
      message: `${dish.name} contains ${hits.join(', ')}.` });
  }
  if (breaksDiet(dish, profile)) {
    found.push({ code: 'DIET', dishId: dish.id,
      message: `${dish.name} does not fit a ${profile.diet} diet.` });
  }
  return found;
}

export function cartTotal(lines: CartLine[]): number {
  return lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0);
}

export function checkCart(lines: CartLine[], profile: Profile, budget = profile.budget): Violation[] {
  // In a group order each line is checked against the person who will eat it.
  const found = lines.flatMap((l) => checkDish(l.dish, l.eater
    ? { ...profile, diet: l.eater.diet, allergens: l.eater.allergens }
    : profile));
  const total = cartTotal(lines);
  if (total > budget) {
    found.push({ code: 'BUDGET', message: `Total ₹${total} is over the ₹${budget} budget.` });
  }
  return found;
}
