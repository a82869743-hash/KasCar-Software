import { BRAND } from '../config/brand';

const API = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

export type BrandInfo = typeof BRAND;

/** Copy the saved values (from the server) over the built-in brand. */
export function applyBrand(data: Partial<BrandInfo> | null | undefined) {
  if (!data) return;
  for (const [k, v] of Object.entries(data)) {
    if (k in BRAND && typeof v === 'string' && (v.trim() || k !== 'name')) {
      (BRAND as Record<string, string>)[k] = v;
    }
  }
  if (BRAND.name) document.title = BRAND.name;
}

/** Fetch the garage details saved in Super Admin. Never blocks start-up for more than 3 s. */
export async function loadBrand() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 3000);
  try {
    const res = await fetch(`${API}/public/brand`, { signal: ctl.signal });
    if (res.ok) applyBrand((await res.json()).data);
  } catch {
    /* offline or server down: keep the built-in details */
  } finally {
    clearTimeout(timer);
  }
}

const fill = (s: string) => s.replace(/\{name\}/gi, BRAND.name).replace(/\{city\}/gi, BRAND.city);

/** Printed terms, one per line. */
export function termLines(kind: 'jobcard' | 'invoice'): string[] {
  const raw = kind === 'jobcard' ? BRAND.termsJobcard : BRAND.termsInvoice;
  return (raw || '').split('\n').map((l) => fill(l.trim())).filter(Boolean);
}

/** Footer line on printed documents. */
export function footerLine(withAddress = true): string {
  if (BRAND.docFooter?.trim()) return fill(BRAND.docFooter.trim());
  const phones = [BRAND.phone2, BRAND.phone].filter(Boolean).join(' / ');
  return [withAddress ? BRAND.address : `${BRAND.name}, ${BRAND.city}`, phones && `Ph: ${phones}`, BRAND.email]
    .filter(Boolean).join(' | ');
}
