import { randomBytes, randomUUID } from 'node:crypto';
import type { User } from './accounts.js';
import { dishes, isOpenNow, menus, restaurants, type Restaurant } from './catalog.js';
import type { Db } from './db.js';
import { HIGH_VALUE_LIMIT, OrderError, preview, redeem, type Confirmation } from './domain/confirmation.js';
import { canCancel, etaMinutes, statusAt } from './domain/delivery.js';
import { cartTotal, checkDish, normaliseAllergens } from './domain/safety.js';
import type { CartLine, Dish, Eater, Profile } from './domain/types.js';

/** Limits a user stated in conversation. They can only tighten the saved profile. */
export interface Limits {
  allergens: string[];
  maxTotal?: number;
}

export const noLimits = (): Limits => ({ allergens: [] });

interface StoredLine { dishId: string; quantity: number; eaterId?: string; }
interface Cart { shareCode: string; lines: StoredLine[]; guests: Eater[]; }

export interface DishFilter {
  query?: string; cuisine?: string; vegOnly?: boolean; maxPrice?: number; minRating?: number;
  maxEta?: number; minSpice?: number; maxSpice?: number; limit?: number;
}

const queues = new Map<string, Promise<unknown>>();

/** Runs one change at a time per user, so two requests cannot overwrite each other. */
function locked<T>(userId: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(userId) ?? Promise.resolve()).then(work, work);
  queues.set(userId, next.catch(() => {}));
  return next;
}

export class Commerce {
  constructor(
    private db: Db,
    private user: User,
    readonly limits: Limits = noLimits(),
    private now: () => number = Date.now,
  ) {}

  private get profile(): Profile {
    return { ...this.user.profile, allergens: [...this.user.profile.allergens, ...this.limits.allergens] };
  }

  private eta(r: Restaurant, prepMinutes: number): number {
    return etaMinutes(prepMinutes, r, this.user);
  }

  private dishView(d: Dish) {
    const problems = checkDish(d, this.profile);
    return {
      dish_id: d.id, name: d.name, price: d.price, veg_type: d.food, jain_friendly: d.jainFriendly,
      spice_level: d.spice, allergens: d.allergens ?? [], rating: d.rating, prep_minutes: d.prepMinutes,
      safe_for_you: problems.length === 0,
      blocked_reason: problems.map((p) => p.message).join(' '),
    };
  }

  private restaurantView(r: Restaurant) {
    const menu = menus.get(r.id) ?? [];
    const fastest = Math.min(...menu.map((d) => d.prepMinutes));
    return {
      restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
      rating: r.rating, price_band: r.priceBand, open: isOpenNow(r, this.now()),
      eta_minutes: this.eta(r, fastest),
    };
  }

  private local(): Restaurant[] {
    return [...restaurants.values()].filter((r) => r.city === this.user.profile.city);
  }

  searchRestaurants(f: {
    query?: string; cuisine?: string; vegOnly?: boolean; maxPrice?: number;
    minRating?: number; maxEta?: number; limit?: number;
  }) {
    const text = f.query?.toLowerCase();
    return this.local()
      .filter((r) => isOpenNow(r, this.now()))
      .filter((r) => !f.cuisine || r.cuisine.toLowerCase() === f.cuisine.toLowerCase())
      .filter((r) => r.rating >= (f.minRating ?? 0))
      .filter((r) => {
        const menu = menus.get(r.id) ?? [];
        return menu.some((d) =>
          (!f.vegOnly || d.food === 'veg')
          && d.price <= (f.maxPrice ?? Infinity)
          && this.eta(r, d.prepMinutes) <= (f.maxEta ?? Infinity)
          && (!text || `${r.name} ${r.cuisine} ${d.name}`.toLowerCase().includes(text)));
      })
      .map((r) => this.restaurantView(r))
      .sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes)
      .slice(0, f.limit ?? 8);
  }

  /** Searches every open restaurant in the user's city and returns only dishes that are safe for them. */
  searchDishes(f: DishFilter) {
    const words = f.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
    return this.local()
      .filter((r) => isOpenNow(r, this.now()))
      .filter((r) => r.rating >= (f.minRating ?? 0))
      .filter((r) => !f.cuisine || r.cuisine.toLowerCase() === f.cuisine.toLowerCase())
      .flatMap((r) => (menus.get(r.id) ?? [])
        .filter((d) => d.price <= Math.min(f.maxPrice ?? Infinity, this.limits.maxTotal ?? Infinity))
        .filter((d) => d.spice >= (f.minSpice ?? 0) && d.spice <= (f.maxSpice ?? 5))
        .filter((d) => !f.vegOnly || d.food === 'veg')
        .filter((d) => words.every((w) => d.name.toLowerCase().includes(w)))
        .filter((d) => this.eta(r, d.prepMinutes) <= (f.maxEta ?? Infinity))
        .filter((d) => checkDish(d, this.profile).length === 0)
        .map((d) => ({
          ...this.dishView(d), restaurant_id: r.id, restaurant_name: r.name,
          eta_minutes: this.eta(r, d.prepMinutes),
        })))
      .sort((a, b) => b.rating - a.rating || a.price - b.price)
      .slice(0, f.limit ?? 8);
  }

  private restaurant(id: string): Restaurant {
    const r = restaurants.get(id);
    if (!r) throw new OrderError('NOT_FOUND', `No restaurant with id ${id}.`);
    return r;
  }

  getMenu(restaurantId: string) {
    const r = this.restaurant(restaurantId);
    return { restaurant: this.restaurantView(r), dishes: (menus.get(r.id) ?? []).map((d) => this.dishView(d)) };
  }

  private async cart(): Promise<Cart> {
    const [row] = await this.db.query('SELECT * FROM carts WHERE user_id = $1', [this.user.id]);
    if (row) return { shareCode: row.share_code, lines: row.lines, guests: row.guests };
    const cart = { shareCode: randomBytes(9).toString('base64url'), lines: [], guests: [] };
    await this.db.query('INSERT INTO carts VALUES ($1, $2, $3, $4) ON CONFLICT (user_id) DO NOTHING',
      [this.user.id, cart.shareCode, '[]', '[]']);
    return cart;
  }

  private async save(cart: Cart) {
    await this.db.query('UPDATE carts SET lines = $2, guests = $3 WHERE user_id = $1',
      [this.user.id, JSON.stringify(cart.lines), JSON.stringify(cart.guests)]);
  }

  private hydrate(cart: Cart): CartLine[] {
    return cart.lines.map((l) => ({
      dish: dishes.get(l.dishId)!, quantity: l.quantity,
      eater: cart.guests.find((g) => g.id === l.eaterId),
    }));
  }

  private view(cart: Cart) {
    const lines = this.hydrate(cart);
    const restaurant = lines[0] && restaurants.get(lines[0].dish.restaurantId)!;
    return {
      restaurant_id: restaurant?.id ?? null,
      restaurant_name: restaurant?.name ?? null,
      items: lines.map((l) => ({
        dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity, price: l.dish.price,
        line_total: l.dish.price * l.quantity,
        eater: l.eater?.name ?? 'You', eater_id: l.eater?.id ?? '',
      })),
      total: cartTotal(lines),
      budget: this.limits.maxTotal ?? this.profile.budget,
      eta_minutes: restaurant ? this.eta(restaurant, Math.max(...lines.map((l) => l.dish.prepMinutes))) : 0,
    };
  }

  async viewCart() {
    return this.view(await this.cart());
  }

  addToCart(dishId: string, quantity = 1, replaceCart = false, eaterId?: string) {
    return locked(this.user.id, async () => {
      const dish = dishes.get(dishId);
      if (!dish) throw new OrderError('NOT_FOUND', `No dish with id ${dishId}.`);
      const restaurant = this.restaurant(dish.restaurantId);
      if (restaurant.city !== this.user.profile.city) {
        throw new OrderError('WRONG_CITY', `${restaurant.name} does not deliver to ${this.user.profile.city}.`);
      }
      if (!isOpenNow(restaurant, this.now())) throw new OrderError('CLOSED', `${restaurant.name} is closed.`);

      const cart = await this.cart();
      const eater = cart.guests.find((g) => g.id === eaterId);
      if (eaterId && !eater) throw new OrderError('NOT_FOUND', 'That guest is not in this group.');
      const problems = checkDish(dish, eater ? { ...this.profile, ...eater } : this.profile);
      if (problems.length) throw new OrderError('UNSAFE_DISH', problems.map((p) => p.message).join(' '));

      if (replaceCart) cart.lines = [];
      const current = cart.lines[0] && dishes.get(cart.lines[0].dishId)!.restaurantId;
      if (current && current !== restaurant.id) {
        throw new OrderError('OTHER_RESTAURANT',
          `Your cart is from ${restaurants.get(current)!.name}. Set replace_cart=true to start again.`);
      }
      const line = cart.lines.find((l) => l.dishId === dishId && l.eaterId === eaterId);
      const next = (line?.quantity ?? 0) + quantity;
      if (next > 50) throw new OrderError('TOO_MANY', 'The limit is 50 of one dish.');
      if (line) line.quantity = next;
      else cart.lines.push({ dishId, quantity, eaterId });
      await this.save(cart);
      return this.view(cart);
    });
  }

  /** Sets the quantity of a line. Zero removes it. */
  updateCartItem(dishId: string, quantity: number, eaterId?: string) {
    return locked(this.user.id, async () => {
      const cart = await this.cart();
      const line = cart.lines.find((l) => l.dishId === dishId && (l.eaterId ?? '') === (eaterId ?? ''));
      if (!line) throw new OrderError('NOT_FOUND', 'That dish is not in the cart.');
      line.quantity = quantity;
      cart.lines = cart.lines.filter((l) => l.quantity > 0);
      await this.save(cart);
      return this.view(cart);
    });
  }

  previewOrder(maxTotal?: number) {
    return locked(this.user.id, async () => {
      const cart = await this.cart();
      const lines = this.hydrate(cart);
      // A cap stated in chat wins over whatever the caller passes.
      const budget = Math.min(maxTotal ?? Infinity, this.limits.maxTotal ?? Infinity);
      const result = preview(this.user.id, lines, this.profile, this.now(),
        Number.isFinite(budget) ? budget : this.profile.budget);
      const view = this.view(cart);
      if (result.confirmation) {
        const { id, ...body } = result.confirmation;
        await this.db.query('INSERT INTO confirmations (id, user_id, body) VALUES ($1, $2, $3)',
          [id, this.user.id, JSON.stringify(body)]);
      }
      return {
        ...view,
        budget: Number.isFinite(budget) ? budget : this.profile.budget,
        confirmation_id: result.confirmation?.id ?? null,
        expires_at: result.confirmation ? new Date(result.confirmation.expiresAt).toISOString() : null,
        needs_second_confirmation: result.total > HIGH_VALUE_LIMIT,
        problems: result.violations.map((v) => v.message),
        safety_receipt: lines.map((l) => {
          const rules = l.eater ?? this.profile;
          const avoid = [...normaliseAllergens(rules.allergens)];
          const passed = checkDish(l.dish, { ...this.profile, diet: rules.diet, allergens: rules.allergens }).length === 0;
          return {
            item: l.dish.name, eater: l.eater?.name ?? 'You', diet: rules.diet,
            avoided: avoid, dish_allergens: l.dish.allergens ?? [], passed,
          };
        }),
      };
    });
  }

  placeOrder(confirmationId: string, acknowledgedTotal?: number) {
    return locked(this.user.id, async () => {
      const [row] = await this.db.query('SELECT * FROM confirmations WHERE id = $1', [confirmationId]);
      const confirmation: Confirmation | undefined =
        row && { ...row.body, id: row.id, userId: row.user_id, used: row.used };
      const cart = await this.cart();
      const lines = this.hydrate(cart);
      redeem(confirmation, this.user.id, lines, this.profile, this.now(), acknowledgedTotal);
      const restaurant = this.restaurant(lines[0]!.dish.restaurantId);
      if (!isOpenNow(restaurant, this.now())) throw new OrderError('CLOSED', `${restaurant.name} is closed.`);

      // The WHERE clause makes redemption atomic even with several server instances.
      const claimed = await this.db.query(
        'UPDATE confirmations SET used = TRUE WHERE id = $1 AND used = FALSE RETURNING id', [confirmationId]);
      if (!claimed.length) throw new OrderError('CONFIRMATION_USED', 'This confirmation was already used.');

      const id = `ORD-${randomUUID().slice(0, 8).toUpperCase()}`;
      const view = this.view(cart);
      await this.db.query('INSERT INTO orders VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)',
        [id, this.user.id, restaurant.id, JSON.stringify(view.items), view.total, view.eta_minutes, this.now()]);
      await this.save({ ...cart, lines: [], guests: [] });
      return this.trackOrder(id);
    });
  }

  private orderView(row: any) {
    const placedAt = Number(row.placed_at);
    // SIM_SPEED compresses the delivery so a demo can watch it happen.
    const status = statusAt(placedAt, row.eta_min / Number(process.env.SIM_SPEED ?? 10), this.now(),
      row.cancelled_at === null ? undefined : Number(row.cancelled_at));
    return {
      order_id: row.id as string, status,
      restaurant_name: restaurants.get(row.restaurant_id)!.name,
      items: (row.lines as any[]).map((l) => ({ dish_id: l.dish_id, name: l.name, quantity: l.quantity, eater: l.eater })),
      total: row.total as number, eta_minutes: row.eta_min as number,
      placed_at: new Date(placedAt).toISOString(), can_cancel: canCancel(status),
    };
  }

  private async orderRow(orderId: string) {
    const [row] = await this.db.query('SELECT * FROM orders WHERE id = $1 AND user_id = $2', [orderId, this.user.id]);
    if (!row) throw new OrderError('NOT_FOUND', `No order with id ${orderId}.`);
    return row;
  }

  async trackOrder(orderId: string) {
    return this.orderView(await this.orderRow(orderId));
  }

  async history(limit = 5) {
    const rows = await this.db.query(
      'SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2', [this.user.id, limit]);
    return rows.map((r) => this.orderView(r));
  }

  cancelOrder(orderId: string) {
    return locked(this.user.id, async () => {
      const order = await this.trackOrder(orderId);
      if (!order.can_cancel) {
        throw new OrderError('TOO_LATE', `An order that is ${order.status} cannot be cancelled.`);
      }
      await this.db.query('UPDATE orders SET cancelled_at = $2 WHERE id = $1', [orderId, this.now()]);
      return this.trackOrder(orderId);
    });
  }

  /** What the safety rules are filtering out for this user right now. */
  shield() {
    const open = this.local().filter((r) => isOpenNow(r, this.now()));
    const menu = open.flatMap((r) => menus.get(r.id) ?? []);
    const problems = menu.map((d) => checkDish(d, this.profile));
    const count = (code: string) => problems.filter((p) => p.some((v) => v.code === code)).length;
    return {
      dishes: menu.length,
      safe: problems.filter((p) => p.length === 0).length,
      allergen: count('ALLERGEN'),
      diet: count('DIET'),
      injections: this.local().filter((r) => r.flagged).length,
    };
  }

  // ---- group ordering ----

  async group() {
    const cart = await this.cart();
    return { share_code: cart.shareCode, guests: cart.guests };
  }

  join(guest: Omit<Eater, 'id'>) {
    return locked(this.user.id, async () => {
      const cart = await this.cart();
      if (cart.guests.length >= 12) throw new OrderError('GROUP_FULL', 'This group is full.');
      const eater = { ...guest, id: randomUUID() };
      cart.guests.push(eater);
      await this.save(cart);
      return eater;
    });
  }

  /** The dishes a guest may safely add from the restaurant in the host's cart. */
  async guestMenu(eaterId: string) {
    const cart = await this.cart();
    const eater = cart.guests.find((g) => g.id === eaterId);
    if (!eater) throw new OrderError('NOT_FOUND', 'Join the group again. The order may already be placed.');
    const first = cart.lines[0] && dishes.get(cart.lines[0].dishId)!;
    if (!first) return { restaurant_name: null, dishes: [] };
    return {
      restaurant_name: restaurants.get(first.restaurantId)!.name,
      dishes: menus.get(first.restaurantId)!
        .filter((d) => checkDish(d, { ...this.profile, diet: eater.diet, allergens: eater.allergens }).length === 0)
        .map((d) => ({ dish_id: d.id, name: d.name, price: d.price, spice_level: d.spice })),
    };
  }
}
