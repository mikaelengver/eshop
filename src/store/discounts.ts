import type { DB } from '../db.ts';
import { formatSek } from '../money.ts';

export interface DiscountCode {
  id: number;
  code: string;
  kind: 'percent' | 'fixed';
  value: number;
  min_subtotal: number;
  usage_limit: number | null;
  used_count: number;
  expires_at: string | null;
  active: number;
}

export type DiscountCheck = { ok: true; discount: DiscountCode } | { ok: false; reason: string };

export function findDiscount(db: DB, code: string): DiscountCode | undefined {
  return db.prepare('SELECT * FROM discount_codes WHERE code = ?').get(code.trim()) as DiscountCode | undefined;
}

/** Checks whether a code can be used for a cart with the given subtotal. Messages are customer-facing (Swedish). */
export function checkDiscount(db: DB, code: string, subtotal: number, now = new Date()): DiscountCheck {
  const discount = findDiscount(db, code);
  if (!discount || !discount.active) return { ok: false, reason: 'Rabattkoden finns inte.' };
  if (discount.expires_at && new Date(discount.expires_at) < now) {
    return { ok: false, reason: 'Rabattkoden har gått ut.' };
  }
  if (discount.usage_limit != null && discount.used_count >= discount.usage_limit) {
    return { ok: false, reason: 'Rabattkoden är förbrukad.' };
  }
  if (subtotal < discount.min_subtotal) {
    return { ok: false, reason: `Rabattkoden gäller vid köp över ${formatSek(discount.min_subtotal)}.` };
  }
  return { ok: true, discount };
}

export interface DiscountInput {
  code: string;
  kind: 'percent' | 'fixed';
  value: number;
  minSubtotal?: number;
  usageLimit?: number | null;
  expiresAt?: string | null;
}

export function createDiscount(db: DB, input: DiscountInput): DiscountCode {
  const code = input.code.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,32}$/.test(code)) throw new Error('Code must be 3–32 letters, digits, - or _.');
  if (!Number.isInteger(input.value) || input.value <= 0) throw new Error('Value must be greater than 0.');
  if (input.kind === 'percent' && input.value > 100) throw new Error('Percent cannot exceed 100.');
  if (findDiscount(db, code)) throw new Error('That code already exists.');
  const { lastInsertRowid } = db
    .prepare(
      'INSERT INTO discount_codes (code, kind, value, min_subtotal, usage_limit, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(code, input.kind, input.value, input.minSubtotal ?? 0, input.usageLimit ?? null, input.expiresAt ?? null);
  return db.prepare('SELECT * FROM discount_codes WHERE id = ?').get(Number(lastInsertRowid)) as unknown as DiscountCode;
}

export function listDiscounts(db: DB): DiscountCode[] {
  return db.prepare('SELECT * FROM discount_codes ORDER BY id DESC').all() as unknown as DiscountCode[];
}

export function setDiscountActive(db: DB, id: number, active: boolean): void {
  db.prepare('UPDATE discount_codes SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
}

export function describeDiscount(d: Pick<DiscountCode, 'kind' | 'value'>): string {
  return d.kind === 'percent' ? `${d.value}%` : formatSek(d.value);
}
