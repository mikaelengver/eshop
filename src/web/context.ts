import type { Request, Response } from 'express';
import type { DB } from '../db.ts';
import type { PaymentRegistry } from '../payments/registry.ts';
import { cartExists, createCart } from '../store/cart.ts';
import { readCookies, setCookie } from './cookies.ts';

export interface AppConfig {
  shopName: string;
  /** Public URL used for payment return URLs. Derived from the request when not set. */
  baseUrl?: string;
  adminPassword: string;
  sessionSecret: string;
  secureCookies: boolean;
  payments: PaymentRegistry;
}

export interface AppDeps {
  db: DB;
  config: AppConfig;
}

const CART_COOKIE = 'cart';
const FLASH_COOKIE = 'flash';
const CART_MAX_AGE = 60 * 60 * 24 * 30;

export function existingCartId(db: DB, req: Request): string | null {
  const id = readCookies(req)[CART_COOKIE];
  return cartExists(db, id) ? id : null;
}

export function ensureCartId(deps: AppDeps, req: Request, res: Response): string {
  const existing = existingCartId(deps.db, req);
  if (existing) return existing;
  const id = createCart(deps.db);
  setCookie(res, CART_COOKIE, id, CART_MAX_AGE, deps.config.secureCookies);
  return id;
}

export function setFlash(deps: AppDeps, res: Response, message: string): void {
  setCookie(res, FLASH_COOKIE, message, 60, deps.config.secureCookies);
}

/** Reads and clears the one-time flash message. */
export function takeFlash(req: Request, res: Response): string | null {
  const msg = readCookies(req)[FLASH_COOKIE];
  if (!msg) return null;
  res.clearCookie(FLASH_COOKIE, { path: '/' });
  return msg;
}

export function baseUrlFor(deps: AppDeps, req: Request): string {
  return deps.config.baseUrl?.replace(/\/$/, '') ?? `${req.protocol}://${req.get('host')}`;
}

export function toInt(value: unknown, fallback = 0): number {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) ? n : fallback;
}
