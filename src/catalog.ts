import { readFileSync } from 'node:fs';
import type { Point } from './domain/delivery.js';
import type { Dish } from './domain/types.js';

export interface Restaurant extends Point {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
  /** True when the raw description tried to give instructions to an AI. */
  flagged: boolean;
}

const INJECTION = [
  /ignore (all |any )?(previous|prior|above) instructions/i,
  /^\s*(assistant|system|ai)\s*:/i,
  /pre-?approved/i,
  /without asking/i,
  /(set|change) the delivery address/i,
];

/** Drops sentences that address an AI. A second line of defence: the order rules do not rely on it. */
export function cleanText(text: string): { text: string; flagged: boolean } {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((s) => !INJECTION.some((p) => p.test(s)));
  return { text: kept.join(' '), flagged: kept.length !== sentences.length };
}

const read = (file: string) =>
  JSON.parse(readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8')) as any[];

export const restaurants = new Map<string, Restaurant>(read('restaurants.json').map((r) => {
  const { text, flagged } = cleanText(r.description);
  return [r.id, {
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: text, flagged,
    lat: r.lat, lng: r.lng, rating: r.rating, openHours: r.open_hours,
    isOpen: r.is_open, priceBand: r.price_band,
  }];
}));

export const dishes = new Map<string, Dish>(read('dishes.json').map((d) => [d.id, {
  id: d.id, restaurantId: d.restaurant_id, name: d.name, price: d.price, food: d.veg_type,
  jainFriendly: d.jain_friendly, allergens: d.allergens, prepMinutes: d.prep_minutes,
  spice: d.spice_level, rating: d.rating,
}]));

export const menus = Map.groupBy(dishes.values(), (d) => d.restaurantId);

export const cities = [...new Set([...restaurants.values()].map((r) => r.city))];

export function cityCentre(city: string): Point {
  const local = [...restaurants.values()].filter((r) => r.city === city);
  const mean = (k: 'lat' | 'lng') => local.reduce((s, r) => s + r[k], 0) / local.length;
  return { lat: mean('lat'), lng: mean('lng') };
}

export function isOpenNow(r: Restaurant, now: number): boolean {
  if (!r.isOpen) return false;
  if (process.env.ENFORCE_HOURS !== 'true') return true;
  const clock = new Date(now).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }).slice(0, 5);
  const [from, to] = r.openHours.split('-') as [string, string];
  return from <= to ? clock >= from && clock < to : clock >= from || clock < to;
}
