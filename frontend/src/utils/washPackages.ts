// Wash and detailing packages: car sizes and the price for a size.

export const CAR_SIZES = [
  { key: 'hatch', label: 'Hatchback' },
  { key: 'sedan', label: 'Sedan' },
  { key: 'suv', label: 'SUV / MUV' },
  { key: 'luxury', label: 'Luxury' },
] as const;
export type CarSize = typeof CAR_SIZES[number]['key'];

export const PACKAGE_CATEGORIES = [
  { key: 'wash', label: 'Wash' },
  { key: 'detailing', label: 'Detailing' },
  { key: 'coating', label: 'Coating / PPF' },
  { key: 'interior', label: 'Interior' },
  { key: 'other', label: 'Other' },
];

export interface WashPackage {
  id: number; service_name: string; category: string; includes: string | null; default_rate: string | number;
  price_hatch: string | number | null; price_sedan: string | number | null; price_suv: string | number | null; price_luxury: string | number | null;
  duration_min: number | null; sort_order: number; is_active: number;
}

/** Price of a package for a car size (falls back to the plain rate). */
export function packagePrice(p: Pick<WashPackage, 'default_rate' | 'price_hatch' | 'price_sedan' | 'price_suv' | 'price_luxury'>, size: CarSize | '') {
  const v = size ? p[`price_${size}` as const] : null;
  const n = v === null || v === undefined || v === '' ? Number(p.default_rate) : Number(v);
  return Number.isFinite(n) ? n : 0;
}

