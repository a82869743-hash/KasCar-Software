// Offer shape shared by the Offers page, the job card offer box and WhatsApp campaigns.
export interface Offer {
  id: number; title: string; code: string | null; description: string | null;
  discount_type: 'percent' | 'flat'; value: number; max_discount: number | null; min_bill: number | null;
  applies_to: 'all' | 'labour' | 'parts' | 'selected'; services: string[];
  valid_from: string | null; valid_to: string | null; usage_limit: number | null; per_customer_limit: number | null;
  is_active: boolean; used: number; discount_given: number; state: 'running' | 'upcoming' | 'ended' | 'off' | 'used_up'; label: string;
}

const niceDate = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** Text for a WhatsApp campaign or a message to one customer. */
export function offerMessage(o: Pick<Offer, 'title' | 'label' | 'description' | 'code' | 'valid_to'>): string {
  return [
    `*${o.title}*`,
    o.label.charAt(0).toUpperCase() + o.label.slice(1) + '.',
    o.description || '',
    o.valid_to ? `Valid till ${niceDate(o.valid_to)}.` : '',
    o.code ? `Show code *${o.code}* when you visit.` : '',
  ].filter(Boolean).join('\n');
}

export const OFFER_STATE: Record<Offer['state'], { label: string; cls: string }> = {
  running: { label: 'Running', cls: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
  upcoming: { label: 'Starts later', cls: 'bg-sky-100 text-sky-700 border-sky-200' },
  ended: { label: 'Ended', cls: 'bg-slate-100 text-slate-500 border-slate-200' },
  off: { label: 'Switched off', cls: 'bg-slate-100 text-slate-500 border-slate-200' },
  used_up: { label: 'Used up', cls: 'bg-amber-100 text-amber-800 border-amber-200' },
};
