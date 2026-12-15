import { randomUUID } from 'node:crypto';
import type { DB } from '../db.ts';
import type { PriceLine } from '../pricing.ts';
import type { Product } from './catalog.ts';

export const MAX_LINE_QUANTITY = 99;

export interface CartLine extends PriceLine {
  slug: string;
  imageUrl: string | null;
  stock: number | null;
  lineTotal: number;
}

export interface Cart {
  id: string;
  discountCode: string | null;
  lines: CartLine[];
  itemCount: number;
}

export function createCart(db: DB): string {
  const id = randomUUID();
  db.prepare('INSERT INTO carts (id) VALUES (?)').run(id);
  return id;
}

export function cartExists(db: DB, id: string | undefined): id is string {
  if (!id) return false;
  return db.prepare('SELECT 1 FROM carts WHERE id = ?').get(id) !== undefined;
}

export function getCart(db: DB, id: string): Cart {
  const cart = db.prepare('SELECT * FROM carts WHERE id = ?').get(id) as
    | { id: string; discount_code: string | null }
    | undefined;
  const rows = db
    .prepare(
      `SELECT ci.quantity, p.* FROM cart_items ci JOIN products p ON p.id = ci.product_id
       WHERE ci.cart_id = ? AND p.status = 'active' ORDER BY p.title`,
    )
    .all(id) as unknown as (Product & { quantity: number })[];
  const lines: CartLine[] = rows.map((r) => ({
    productId: r.id,
    title: r.title,
    sku: r.sku,
    slug: r.slug,
    imageUrl: r.image_url,
    stock: r.stock,
    unitPrice: r.price,
    vatRate: r.vat_rate,
    quantity: r.quantity,
    lineTotal: r.price * r.quantity,
  }));
  return {
    id,
    discountCode: cart?.discount_code ?? null,
    lines,
    itemCount: lines.reduce((n, l) => n + l.quantity, 0),
  };
}

function clampQuantity(product: Product, quantity: number): number {
  let q = Math.min(Math.max(Math.floor(quantity), 0), MAX_LINE_QUANTITY);
  if (product.stock != null) q = Math.min(q, product.stock);
  return q;
}

/** Adds to the cart, never beyond what is in stock. Returns the resulting line quantity. */
export function addToCart(db: DB, cartId: string, productId: number, quantity = 1): number {
  const product = db.prepare("SELECT * FROM products WHERE id = ? AND status = 'active'").get(productId) as
    | Product
    | undefined;
  if (!product) throw new Error('Produkten finns inte.');
  const existing = db
    .prepare('SELECT quantity FROM cart_items WHERE cart_id = ? AND product_id = ?')
    .get(cartId, productId) as { quantity: number } | undefined;
  return setLineQuantity(db, cartId, product, (existing?.quantity ?? 0) + quantity);
}

export function updateCartQuantity(db: DB, cartId: string, productId: number, quantity: number): number {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as Product | undefined;
  if (!product) return 0;
  return setLineQuantity(db, cartId, product, quantity);
}

function setLineQuantity(db: DB, cartId: string, product: Product, quantity: number): number {
  const q = clampQuantity(product, quantity);
  if (q === 0) {
    db.prepare('DELETE FROM cart_items WHERE cart_id = ? AND product_id = ?').run(cartId, product.id);
  } else {
    db.prepare(
      `INSERT INTO cart_items (cart_id, product_id, quantity) VALUES (?, ?, ?)
       ON CONFLICT (cart_id, product_id) DO UPDATE SET quantity = excluded.quantity`,
    ).run(cartId, product.id, q);
  }
  return q;
}

export function setCartDiscount(db: DB, cartId: string, code: string | null): void {
  db.prepare('UPDATE carts SET discount_code = ? WHERE id = ?').run(code, cartId);
}

export function clearCart(db: DB, cartId: string): void {
  db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(cartId);
  setCartDiscount(db, cartId, null);
}
