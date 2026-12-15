import type { PaymentProvider } from './types.ts';

export class PaymentRegistry {
  #providers = new Map<string, PaymentProvider>();

  constructor(providers: PaymentProvider[] = []) {
    for (const p of providers) this.register(p);
  }

  register(provider: PaymentProvider): void {
    if (this.#providers.has(provider.id)) throw new Error(`Payment provider "${provider.id}" is already registered.`);
    this.#providers.set(provider.id, provider);
  }

  get(id: string): PaymentProvider | undefined {
    return this.#providers.get(id);
  }

  list(): PaymentProvider[] {
    return [...this.#providers.values()];
  }
}
