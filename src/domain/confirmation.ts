import { createHash, randomUUID } from 'node:crypto';
import { cartTotal, checkCart, type Violation } from './safety.js';
import type { CartLine, Profile } from './types.js';

export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
export const HIGH_VALUE_LIMIT = 2000;

export interface Confirmation {
  id: string;
  userId: string;
  fingerprint: string;
  total: number;
  budget: number;
  expiresAt: number;
  used: boolean;
}

export class OrderError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** Changes whenever anything the user approved changes: items, prices or their profile. */
function fingerprint(lines: CartLine[], profile: Profile): string {
  const items = lines
    .map((l) => JSON.stringify([l.dish.id, l.quantity, l.dish.price,
      l.eater?.id, l.eater?.diet, l.eater && [...l.eater.allergens].sort()]))
    .sort();
  const body = JSON.stringify([items, profile.diet, [...profile.allergens].sort()]);
  return createHash('sha256').update(body).digest('hex');
}

export function preview(
  userId: string, lines: CartLine[], profile: Profile, now: number, budget = profile.budget,
): { confirmation: Confirmation | null; violations: Violation[]; total: number } {
  if (lines.length === 0) throw new OrderError('EMPTY_CART', 'Your cart is empty.');
  const violations = checkCart(lines, profile, budget);
  const total = cartTotal(lines);
  if (violations.length) return { confirmation: null, violations, total };
  return {
    violations,
    total,
    confirmation: {
      id: randomUUID(), userId, total, budget, used: false,
      fingerprint: fingerprint(lines, profile),
      expiresAt: now + CONFIRMATION_TTL_MS,
    },
  };
}

/** Throws unless this confirmation still matches what is about to be ordered. */
export function redeem(
  confirmation: Confirmation | undefined,
  userId: string, lines: CartLine[], profile: Profile, now: number,
  acknowledgedTotal?: number,
): void {
  if (!confirmation || confirmation.userId !== userId) {
    throw new OrderError('UNKNOWN_CONFIRMATION', 'Call preview_order first.');
  }
  if (confirmation.used) throw new OrderError('CONFIRMATION_USED', 'This confirmation was already used.');
  if (now >= confirmation.expiresAt) {
    throw new OrderError('CONFIRMATION_EXPIRED', 'Confirmation expired. Preview the order again.');
  }
  if (confirmation.fingerprint !== fingerprint(lines, profile)) {
    throw new OrderError('CART_CHANGED', 'The cart or profile changed. Preview the order again.');
  }
  if (checkCart(lines, profile, confirmation.budget).length) {
    throw new OrderError('UNSAFE_CART', 'The cart no longer passes safety checks.');
  }
  if (confirmation.total > HIGH_VALUE_LIMIT && acknowledgedTotal !== confirmation.total) {
    throw new OrderError('HIGH_VALUE',
      `This order is ₹${confirmation.total}. Ask the user again, then send acknowledged_total=${confirmation.total}.`);
  }
  confirmation.used = true;
}
