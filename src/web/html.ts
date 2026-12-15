/** Minimal HTML templating: interpolated values are escaped unless they are SafeHtml. */

export class SafeHtml {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

function render(value: unknown): string {
  if (value == null || value === false) return '';
  if (Array.isArray(value)) return value.map(render).join('');
  if (value instanceof SafeHtml) return value.value;
  return escapeHtml(String(value));
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0];
  values.forEach((v, i) => {
    out += render(v) + strings[i + 1];
  });
  return new SafeHtml(out);
}

/** Marks trusted markup as safe. Never pass user input. */
export function raw(markup: string): SafeHtml {
  return new SafeHtml(markup);
}

export interface PageOptions {
  title: string;
  body: SafeHtml;
  shopName?: string;
  cartCount?: number;
  flash?: string | null;
  nav?: SafeHtml;
}

export function page(opts: PageOptions): string {
  const shopName = opts.shopName ?? 'Eshop';
  const nav =
    opts.nav ??
    html`<nav>
      <a href="/search">Sök</a>
      <a href="/cart" class="cart-link">Varukorg${opts.cartCount ? html` <span class="count">${opts.cartCount}</span>` : ''}</a>
    </nav>`;
  return html`<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${opts.title} · ${shopName}</title>
  <link rel="stylesheet" href="/static/style.css">
</head>
<body>
  <header class="site-header">
    <a href="/" class="logo">${shopName}</a>
    ${nav}
  </header>
  <main>
    ${opts.flash ? html`<p class="flash">${opts.flash}</p>` : ''}
    ${opts.body}
  </main>
  <footer class="site-footer">${shopName} · Alla priser inkl. moms</footer>
</body>
</html>`.value;
}
