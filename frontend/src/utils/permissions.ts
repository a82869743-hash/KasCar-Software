// Mirrors backend/src/middleware/permissions.js: which role permission each page needs.
export type PermKey =
  | 'perm_create_job_card' | 'perm_delete_invoice' | 'perm_view_accounts' | 'perm_view_payments'
  | 'perm_edit_estimate' | 'perm_inventory' | 'perm_customer' | 'perm_reports' | 'perm_settings'
  | 'perm_attendance' | 'perm_payroll' | 'perm_expenses' | 'perm_vendors' | 'perm_leads'
  | 'perm_edit_job_card';

export type Permissions = Partial<Record<PermKey, number | boolean>>;

const PAGE_PERMS: [string, PermKey][] = [
  ['/job-cards/new', 'perm_create_job_card'],
  ['/job-cards?quick=true', 'perm_create_job_card'],
  ['/accounts', 'perm_view_accounts'],
  ['/cash-ledger', 'perm_view_accounts'],
  ['/daily-report', 'perm_reports'],
  ['/exports', 'perm_reports'],
  ['/customer-payments', 'perm_view_payments'],
  ['/client-billing', 'perm_view_payments'],
  ['/estimate-jobs', 'perm_edit_estimate'],
  ['/parts', 'perm_inventory'],
  ['/parts-sales', 'perm_inventory'],
  ['/product-sell', 'perm_inventory'],
  ['/attendance', 'perm_attendance'],
  ['/salary', 'perm_payroll'],
  ['/staff-ledger', 'perm_payroll'],
  ['/expenses', 'perm_expenses'],
  ['/vendors', 'perm_vendors'],
  ['/leads', 'perm_leads'],
  ['/data-import', 'perm_settings'],
  ['/settings/sms', 'perm_settings'],
];

/** Admins may do everything; other roles only what Super Admin → Roles allows. */
export function can(user: { role?: string; permissions?: Permissions } | null | undefined, key: PermKey): boolean {
  if (!user) return false;
  if ((user.role || 'admin') === 'admin') return true;
  const v = user.permissions?.[key];
  return !!v;
}

/** Permission needed to open a page (path may include a query string), or null if none. */
export function pagePerm(path: string): PermKey | null {
  const hit = PAGE_PERMS.find(([p]) => p === path || (!p.includes('?') && path.startsWith(p + '/')));
  return hit ? hit[1] : null;
}

export function canOpen(user: Parameters<typeof can>[0], path: string): boolean {
  const key = pagePerm(path);
  return key ? can(user, key) : true;
}
