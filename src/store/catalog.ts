import type { DB } from '../db.ts';

export interface Product {
  id: number;
  slug: string;
  title: string;
  description: string;
  price: number;
  compare_at_price: number | null;
  vat_rate: number;
  sku: string | null;
  stock: number | null;
  image_url: string | null;
  status: 'active' | 'draft';
  created_at: string;
}

export interface Collection {
  id: number;
  slug: string;
  title: string;
  description: string;
}

export interface ProductInput {
  title: string;
  slug?: string;
  description?: string;
  price: number;
  compareAtPrice?: number | null;
  vatRate?: number;
  sku?: string | null;
  stock?: number | null;
  imageUrl?: string | null;
  status?: 'active' | 'draft';
  collectionIds?: number[];
}

export const VAT_RATES = [25, 12, 6, 0] as const;

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/å|ä/g, 'a')
    .replace(/ö/g, 'o')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'produkt';
}

function uniqueSlug(db: DB, base: string, exceptId?: number): string {
  let slug = base;
  for (let n = 2; ; n++) {
    const row = db.prepare('SELECT id FROM products WHERE slug = ?').get(slug) as { id: number } | undefined;
    if (!row || row.id === exceptId) return slug;
    slug = `${base}-${n}`;
  }
}

export function validateProductInput(input: ProductInput): string[] {
  const errors: string[] = [];
  if (!input.title.trim()) errors.push('Title is required.');
  if (!Number.isInteger(input.price) || input.price < 0) errors.push('Price must be a valid amount.');
  if (input.compareAtPrice != null && (!Number.isInteger(input.compareAtPrice) || input.compareAtPrice < 0)) {
    errors.push('Compare-at price must be a valid amount.');
  }
  if (input.vatRate != null && !(VAT_RATES as readonly number[]).includes(input.vatRate)) {
    errors.push('VAT rate must be 25, 12, 6 or 0.');
  }
  if (input.stock != null && (!Number.isInteger(input.stock) || input.stock < 0)) {
    errors.push('Stock must be a whole number of 0 or more.');
  }
  return errors;
}

export function createProduct(db: DB, input: ProductInput): Product {
  const errors = validateProductInput(input);
  if (errors.length) throw new Error(errors.join(' '));
  const slug = uniqueSlug(db, slugify(input.slug || input.title));
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO products (slug, title, description, price, compare_at_price, vat_rate, sku, stock, image_url, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      slug,
      input.title.trim(),
      input.description ?? '',
      input.price,
      input.compareAtPrice ?? null,
      input.vatRate ?? 25,
      input.sku || null,
      input.stock ?? null,
      input.imageUrl || null,
      input.status ?? 'active',
    );
  const id = Number(lastInsertRowid);
  setProductCollections(db, id, input.collectionIds ?? []);
  return getProduct(db, id)!;
}

export function updateProduct(db: DB, id: number, input: ProductInput): Product {
  const errors = validateProductInput(input);
  if (errors.length) throw new Error(errors.join(' '));
  const slug = uniqueSlug(db, slugify(input.slug || input.title), id);
  db.prepare(
    `UPDATE products SET slug = ?, title = ?, description = ?, price = ?, compare_at_price = ?, vat_rate = ?,
       sku = ?, stock = ?, image_url = ?, status = ? WHERE id = ?`,
  ).run(
    slug,
    input.title.trim(),
    input.description ?? '',
    input.price,
    input.compareAtPrice ?? null,
    input.vatRate ?? 25,
    input.sku || null,
    input.stock ?? null,
    input.imageUrl || null,
    input.status ?? 'active',
    id,
  );
  if (input.collectionIds) setProductCollections(db, id, input.collectionIds);
  return getProduct(db, id)!;
}

function setProductCollections(db: DB, productId: number, collectionIds: number[]): void {
  db.prepare('DELETE FROM product_collections WHERE product_id = ?').run(productId);
  const insert = db.prepare('INSERT OR IGNORE INTO product_collections (product_id, collection_id) VALUES (?, ?)');
  for (const cid of collectionIds) insert.run(productId, cid);
}

export function getProduct(db: DB, id: number): Product | undefined {
  return db.prepare('SELECT * FROM products WHERE id = ?').get(id) as Product | undefined;
}

export function getActiveProductBySlug(db: DB, slug: string): Product | undefined {
  return db.prepare("SELECT * FROM products WHERE slug = ? AND status = 'active'").get(slug) as Product | undefined;
}

export function listProducts(db: DB, opts: { includeDrafts?: boolean; search?: string; limit?: number } = {}): Product[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (!opts.includeDrafts) where.push("status = 'active'");
  if (opts.search?.trim()) {
    where.push('(title LIKE ? OR description LIKE ? OR sku LIKE ?)');
    const like = `%${opts.search.trim()}%`;
    params.push(like, like, like);
  }
  const sql = `SELECT * FROM products ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY created_at DESC, id DESC ${opts.limit ? 'LIMIT ' + Math.floor(opts.limit) : ''}`;
  return db.prepare(sql).all(...params) as unknown as Product[];
}

export function listCollections(db: DB): Collection[] {
  return db.prepare('SELECT * FROM collections ORDER BY title').all() as unknown as Collection[];
}

export function createCollection(db: DB, title: string, description = ''): Collection {
  const { lastInsertRowid } = db
    .prepare('INSERT INTO collections (slug, title, description) VALUES (?, ?, ?)')
    .run(slugify(title), title, description);
  return db.prepare('SELECT * FROM collections WHERE id = ?').get(Number(lastInsertRowid)) as unknown as Collection;
}

export function getCollectionBySlug(db: DB, slug: string): Collection | undefined {
  return db.prepare('SELECT * FROM collections WHERE slug = ?').get(slug) as Collection | undefined;
}

export function listCollectionProducts(db: DB, collectionId: number): Product[] {
  return db
    .prepare(
      `SELECT p.* FROM products p JOIN product_collections pc ON pc.product_id = p.id
       WHERE pc.collection_id = ? AND p.status = 'active' ORDER BY p.title`,
    )
    .all(collectionId) as unknown as Product[];
}

export function productCollectionIds(db: DB, productId: number): number[] {
  return (
    db.prepare('SELECT collection_id FROM product_collections WHERE product_id = ?').all(productId) as {
      collection_id: number;
    }[]
  ).map((r) => r.collection_id);
}

export function isInStock(product: Product, quantity = 1): boolean {
  return product.stock == null || product.stock >= quantity;
}
