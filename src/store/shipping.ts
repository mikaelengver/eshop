import type { DB } from '../db.ts';

export interface ShippingMethod {
  id: number;
  name: string;
  price: number;
  free_over: number | null;
  active: number;
  sort: number;
}

export function listShippingMethods(db: DB): ShippingMethod[] {
  return db
    .prepare('SELECT * FROM shipping_methods WHERE active = 1 ORDER BY sort, id')
    .all() as unknown as ShippingMethod[];
}

export function getShippingMethod(db: DB, id: number): ShippingMethod | undefined {
  return db.prepare('SELECT * FROM shipping_methods WHERE id = ? AND active = 1').get(id) as ShippingMethod | undefined;
}

export function createShippingMethod(db: DB, name: string, price: number, freeOver: number | null = null, sort = 0) {
  db.prepare('INSERT INTO shipping_methods (name, price, free_over, sort) VALUES (?, ?, ?, ?)').run(
    name,
    price,
    freeOver,
    sort,
  );
}
