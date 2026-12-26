import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { cities, cityCentre } from './catalog.js';
import type { Db } from './db.js';
import { OrderError } from './domain/confirmation.js';
import type { Profile } from './domain/types.js';

const derive = promisify(scrypt) as (p: string, salt: string, n: number) => Promise<Buffer>;
const TOKEN_DAYS = 45;

export const profileSchema = z.object({
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
  allergens: z.array(z.string().max(40)).max(20).default([]),
  city: z.string().refine((c) => cities.includes(c), `City must be one of: ${cities.join(', ')}`),
  budget: z.number().int().positive().max(100_000).default(500),
});

export const signupSchema = profileSchema.extend({
  email: z.string().email().max(200),
  password: z.string().min(8).max(200),
  name: z.string().min(1).max(60),
  address: z.string().min(1).max(200),
});

export interface User {
  id: string;
  name: string;
  email: string;
  address: string;
  lat: number;
  lng: number;
  profile: Profile;
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

async function hashPassword(password: string, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${(await derive(password, salt, 64)).toString('hex')}`;
}

export async function issueToken(db: Db, userId: string): Promise<string> {
  const token = `tg_${randomBytes(24).toString('base64url')}`;
  // Only the hash is stored, so a database leak does not leak usable tokens.
  await db.query('INSERT INTO tokens VALUES ($1, $2, $3)',
    [sha(token), userId, Date.now() + TOKEN_DAYS * 86_400_000]);
  return token;
}

export async function signup(db: Db, input: z.infer<typeof signupSchema>): Promise<string> {
  const id = randomUUID();
  const { email, password, name, address, ...profile } = input;
  const at = cityCentre(profile.city);
  const rows = await db.query(
    `INSERT INTO users VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [id, email.toLowerCase(), await hashPassword(password), name, address, at.lat, at.lng, JSON.stringify(profile)]);
  if (!rows.length) throw new OrderError('EMAIL_TAKEN', 'That email is already registered.');
  return issueToken(db, id);
}

export async function login(db: Db, email: string, password: string): Promise<string> {
  const [row] = await db.query('SELECT id, password_hash FROM users WHERE email = $1', [email.toLowerCase()]);
  const salt = row?.password_hash.split(':')[0] ?? 'unknown-user';
  const attempt = Buffer.from(await hashPassword(password, salt));
  const stored = Buffer.from(row?.password_hash ?? '');
  if (attempt.length !== stored.length || !timingSafeEqual(attempt, stored)) {
    throw new OrderError('BAD_LOGIN', 'Wrong email or password.');
  }
  return issueToken(db, row.id);
}

export async function userForToken(db: Db, token: string): Promise<User | null> {
  const [row] = await db.query(
    `SELECT u.* FROM tokens t JOIN users u ON u.id = t.user_id
     WHERE t.hash = $1 AND t.expires_at > $2`, [sha(token), Date.now()]);
  return row ? { id: row.id, name: row.name, email: row.email, address: row.address,
    lat: row.lat, lng: row.lng, profile: row.profile } : null;
}

export async function updateProfile(db: Db, userId: string, profile: Profile): Promise<void> {
  const at = cityCentre(profile.city);
  await db.query('UPDATE users SET profile = $2, lat = $3, lng = $4 WHERE id = $1',
    [userId, JSON.stringify(profile), at.lat, at.lng]);
}
