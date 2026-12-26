import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preview, redeem } from '../src/domain/confirmation.js';
import { canCancel, etaMinutes, statusAt } from '../src/domain/delivery.js';
import { checkDish } from '../src/domain/safety.js';
import type { Dish, Profile } from '../src/domain/types.js';

const dish = (over: Partial<Dish> = {}): Dish => ({
  id: 'd1', restaurantId: 'r1', name: 'Paneer Tikka', price: 250,
  food: 'veg', jainFriendly: false, allergens: ['dairy'], prepMinutes: 20, spice: 2, rating: 4, ...over,
});
const profile: Profile = { diet: 'veg', allergens: ['peanuts'], city: 'Chennai', budget: 500 };
const codes = (d: Dish, p = profile) => checkDish(d, p).map((v) => v.code);
const order = (price: number, quantity = 1) => [{ dish: dish({ price }), quantity }];

test('blocks allergens under any spelling', () => {
  assert.deepEqual(codes(dish({ allergens: ['Groundnut'] })), ['ALLERGEN']);
  assert.deepEqual(codes(dish({ allergens: ['peanut'] }), { ...profile, allergens: ['nuts'] }), ['ALLERGEN']);
});

test('missing allergen data is treated as unsafe', () => {
  assert.deepEqual(codes(dish({ allergens: null })), ['ALLERGEN_UNKNOWN']);
});

test('enforces each diet', () => {
  assert.deepEqual(codes(dish({ food: 'egg' })), ['DIET']);
  assert.deepEqual(codes(dish({ food: 'egg' }), { ...profile, diet: 'eggetarian' }), []);
  assert.deepEqual(codes(dish(), { ...profile, diet: 'jain' }), ['DIET']);
});

test('over budget gets no confirmation id', () => {
  assert.equal(preview('u1', order(600), profile, 0).confirmation, null);
});

test('confirmation is single use, per user, expiring and tied to the cart', () => {
  const { confirmation } = preview('u1', order(250), profile, 0);
  assert.throws(() => redeem(confirmation!, 'u2', order(250), profile, 1), /preview_order/);
  assert.throws(() => redeem(confirmation!, 'u1', order(250, 2), profile, 1), /changed/);
  assert.throws(() => redeem(confirmation!, 'u1', order(250), profile, 600_000), /expired/);
  redeem(confirmation!, 'u1', order(250), profile, 1);
  assert.throws(() => redeem(confirmation!, 'u1', order(250), profile, 2), /already used/);
});

test('orders above ₹2000 need the exact total repeated', () => {
  const rich = { ...profile, budget: 5000 };
  const { confirmation } = preview('u1', order(2500), rich, 0);
  assert.throws(() => redeem(confirmation!, 'u1', order(2500), rich, 1), /Ask the user again/);
  redeem(confirmation!, 'u1', order(2500), rich, 1, 2500);
});

test('order simulator and ETA', () => {
  const here = { lat: 13, lng: 80 };
  assert.equal(etaMinutes(20, here, here), 20);
  assert.equal(statusAt(0, 30, 0), 'PLACED');
  assert.equal(statusAt(0, 30, 20 * 60_000), 'OUT_FOR_DELIVERY');
  assert.equal(statusAt(0, 30, 31 * 60_000), 'DELIVERED');
  assert.equal(canCancel(statusAt(0, 30, 10 * 60_000)), false);
});
