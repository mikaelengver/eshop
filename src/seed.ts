import type { DB } from './db.ts';
import { createCollection, createProduct } from './store/catalog.ts';
import { createDiscount } from './store/discounts.ts';
import { createShippingMethod } from './store/shipping.ts';

/** Fills an empty database with the demo shop "Fjällrost", a small fictional coffee roaster. */
export function seedDemoShop(db: DB): void {
  const coffee = createCollection(db, 'Kaffe', 'Nyrostat kaffe från vårt rosteri i Jämtland.');
  const tea = createCollection(db, 'Te', 'Lösviktste från små odlare.');
  const gear = createCollection(db, 'Tillbehör', 'Allt för en bättre kopp hemma.');

  const products = [
    { title: 'Fjällbryggd Mellanrost 500 g', price: 14900, vatRate: 12, sku: 'KAF-001', stock: 40, c: coffee,
      description: 'Rund och balanserad med toner av mjölkchoklad och hasselnöt. Passar perfekt i bryggaren.' },
    { title: 'Midnattssol Mörkrost 500 g', price: 15900, vatRate: 12, sku: 'KAF-002', stock: 25, c: coffee,
      description: 'Kraftig och fyllig med rostade toner. Bra för både espresso och presskanna.' },
    { title: 'Etiopien Yirgacheffe Ljusrost 250 g', price: 12900, compareAtPrice: 14900, vatRate: 12, sku: 'KAF-003', stock: 4, c: coffee,
      description: 'Blommig och fruktig med toner av citrus och jasmin. Begränsad upplaga.' },
    { title: 'Koffeinfri Mellanrost 500 g', price: 15900, vatRate: 12, sku: 'KAF-004', stock: 12, c: coffee,
      description: 'Allt av smaken, inget av koffeinet. Koffeinfritt med vattenmetoden.' },
    { title: 'Earl Grey Lösvikt 100 g', price: 8900, vatRate: 12, sku: 'TE-001', stock: 30, c: tea,
      description: 'Svart te med bergamott. En klassiker.' },
    { title: 'Grönt te Sencha 100 g', price: 9900, vatRate: 12, sku: 'TE-002', stock: 0, c: tea,
      description: 'Friskt och gräsigt japanskt grönt te.' },
    { title: 'Kaffekvarn Manuell', price: 49900, vatRate: 25, sku: 'TIL-001', stock: 8, c: gear,
      description: 'Konisk kvarn i rostfritt stål med steglös malningsgrad.' },
    { title: 'Presskanna 1 liter', price: 34900, vatRate: 25, sku: 'TIL-002', stock: null, c: gear,
      description: 'Klassisk presskanna i borosilikatglas och stål.' },
    { title: 'Termosmugg 350 ml', price: 22900, vatRate: 25, sku: 'TIL-003', stock: 15, c: gear,
      description: 'Håller kaffet varmt i fyra timmar. Diskmaskinsäker.' },
  ];
  for (const p of products) {
    createProduct(db, {
      title: p.title,
      description: p.description,
      price: p.price,
      compareAtPrice: p.compareAtPrice ?? null,
      vatRate: p.vatRate,
      sku: p.sku,
      stock: p.stock,
      collectionIds: [p.c.id],
    });
  }

  createShippingMethod(db, 'PostNord ombud', 4900, 49900, 1);
  createShippingMethod(db, 'Hemleverans', 9900, null, 2);
  createShippingMethod(db, 'Hämta i butik (Östersund)', 0, null, 3);

  createDiscount(db, { code: 'VALKOMMEN10', kind: 'percent', value: 10 });
  createDiscount(db, { code: 'FIKA50', kind: 'fixed', value: 5000, minSubtotal: 30000 });
}

export function isEmpty(db: DB): boolean {
  return (db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number }).n === 0;
}
