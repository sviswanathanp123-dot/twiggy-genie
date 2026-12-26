export interface Point { lat: number; lng: number; }

const RIDER_KMPH = 20;

export function distanceKm(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export function etaMinutes(prepMinutes: number, from: Point, to: Point): number {
  return Math.ceil(prepMinutes + (distanceKm(from, to) / RIDER_KMPH) * 60);
}

export type OrderStatus =
  'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';

/**
 * Status is derived from the clock, so the simulator needs no background worker
 * and survives server restarts.
 */
export function statusAt(placedAt: number, etaMin: number, now: number, cancelledAt?: number): OrderStatus {
  if (cancelledAt !== undefined) return 'CANCELLED';
  const progress = (now - placedAt) / (etaMin * 60_000);
  if (progress >= 1) return 'DELIVERED';
  if (progress >= 0.6) return 'OUT_FOR_DELIVERY';
  if (progress >= 0.2) return 'PREPARING';
  if (progress >= 0.05) return 'ACCEPTED';
  return 'PLACED';
}

export const canCancel = (s: OrderStatus) => s === 'PLACED' || s === 'ACCEPTED';
