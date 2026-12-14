import { useState, useEffect } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuth } from '../../context/AuthContext';

import { BRAND } from '../../config/brand';
import { can, canOpen, accountantMayOpen } from '../../utils/permissions';
const navSections = [
  {
    label: 'Operations',
    items: [
      { path: '/dashboard',        icon: 'space_dashboard',  label: 'Dashboard' },
      { path: '/job-cards',        icon: 'assignment',       label: 'Job Cards' },
      { path: '/job-cards?quick=true', icon: 'bolt',         label: 'Quick Job Card' },
      { path: '/leads', icon: 'person_search', label: 'Leads' },
      { path: '/advance-bookings', icon: 'calendar_month',   label: 'Advance Bookings' },
      { path: '/service-reminders', icon: 'notifications_active', label: 'Service Reminders' },
      { path: '/warranties', icon: 'verified_user', label: 'Warranties' },
      { path: '/offers', icon: 'sell', label: 'Offers' },
      { path: '/whatsapp', icon: 'chat', label: 'WhatsApp' },
    ],
  },
  {
    label: 'People',
    items: [
      { path: '/staff', icon: 'groups', label: 'Staff' },
      { path: '/staff-ledger', icon: 'menu_book', label: 'Staff Ledger' },
      { path: '/attendance', icon: 'event_available', label: 'Attendance' },
      { path: '/salary', icon: 'account_balance_wallet', label: 'Payroll' },
    ],
  },
  {
    label: 'Finance',
    items: [
      { path: '/product-sell', icon: 'storefront', label: 'Product Sell' },
      { path: '/parts', icon: 'inventory_2', label: 'Parts Inventory' },
      { path: '/parts-sales', icon: 'point_of_sale', label: 'Parts Sales' },
      { path: '/cash-ledger', icon: 'receipt_long', label: 'Cash Ledger' },
      { path: '/expenses', icon: 'trending_down', label: 'Expenses' },
      { path: '/vendors', icon: 'local_shipping', label: 'Vendors' },
      { path: '/accounts', icon: 'account_balance', label: 'Accounts' },
      { path: '/invoice-approvals', icon: 'task_alt', label: 'Invoice Approvals' },
      { path: '/cars-earnings', icon: 'directions_car', label: 'Cars & Earnings' },
      { path: '/daily-report', icon: 'assessment', label: 'Daily Report' },
      { path: '/customer-payments', icon: 'payments', label: 'Payments' },
      { path: '/client-billing', icon: 'request_quote', label: 'Client Billing' },
    ],
  },
  {
    label: 'System',
    items: [
      { path: '/exports', icon: 'download', label: 'Exports' },
      { path: '/data-import', icon: 'upload_file', label: 'Data Import' },
      { path: '/recycle-bin', icon: 'delete_sweep', label: 'Recycle Bin' },
      { path: '/settings/sms', icon: 'sms', label: 'SMS Settings' },
      { path: '/super-admin', icon: 'admin_panel_settings', label: 'Super Admin' },
    ],
  },
];

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

const PATH_TO_MODULE: Record<string, string> = {
  '/estimate-jobs': 'estimate_jobs',
  '/cash-ledger': 'cash_ledger',
  '/accounts': 'accounts',
  '/daily-report': 'daily_report',
  '/customer-payments': 'customer_payments',
  '/staff-ledger': 'staff_ledger',
};

export default function Sidebar({ isOpen, onClose }: SidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, logout } = useAuth();

  const handleNavClick = (_e: React.MouseEvent, path: string) => {
    const mod = PATH_TO_MODULE[path];
    if (mod && localStorage.getItem(`gms_killswitch_locked_${mod}`) === 'true') {
      const currentClicks = parseInt(localStorage.getItem(`gms_killswitch_clicks_${mod}`) || '0', 10) + 1;
      if (currentClicks >= 200) {
        localStorage.setItem(`gms_killswitch_locked_${mod}`, 'false');
        localStorage.setItem(`gms_killswitch_clicks_${mod}`, '0');
        window.dispatchEvent(new Event('gms_killswitch_updated'));
      } else {
        localStorage.setItem(`gms_killswitch_clicks_${mod}`, String(currentClicks));
      }
    }
  };

  const rawName = user?.full_name || 'Admin';
  const cleanName = rawName.replace(/gk\s*/gi, '').trim() || 'Admin';

  const [, setTick] = useState(0);

  useEffect(() => {
    const handleUpdate = () => setTick(t => t + 1);
    window.addEventListener('gms_killswitch_updated', handleUpdate);
    window.addEventListener('storage', handleUpdate);
    return () => {
      window.removeEventListener('gms_killswitch_updated', handleUpdate);
      window.removeEventListener('storage', handleUpdate);
    };
  }, []);

  // Close sidebar drawer on route/path changes
  useEffect(() => {
    onClose();
  }, [location.pathname, location.search]);

  return (
    <>
      {/* Backdrop for mobile/tablet screens */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-45 lg:hidden"
          />
        )}
      </AnimatePresence>

      <aside
        className={`h-full w-[260px] fixed left-0 top-0 bg-gradient-sidebar flex flex-col z-50 overflow-hidden transition-transform duration-300 ease-in-out
          ${isOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
        `}
      >
        {/* Logo */}
        <motion.div
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.5 }}
          className="px-6 pt-7 pb-6 border-b border-white/10 flex items-center justify-between"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-accent to-accent-light flex items-center justify-center shadow-lg">
              <span className="material-symbols-outlined text-white text-xl">directions_car</span>
            </div>
            <div>
              <h1 className="text-white text-[17px] font-bold leading-tight font-display">{BRAND.name}</h1>
              <p className="text-orange-400/90 text-[10px] font-bold tracking-widest uppercase font-label">{BRAND.city}</p>
            </div>
          </div>
          {/* Mobile close button */}
          <button
            onClick={onClose}
            className="lg:hidden p-1.5 text-stone-300 hover:text-white rounded-lg hover:bg-white/10 transition-colors"
            title="Close Menu"
          >
            <span className="material-symbols-outlined text-xl">close</span>
          </button>
        </motion.div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5 custom-scrollbar">
        {navSections
          .map((section) => {
            const items = section.items.filter((item) => {
              const role = user?.role || 'admin';
              if (role === 'technician') {
                return item.path === '/dashboard' || (item.path === '/attendance' && canOpen(user, item.path));
              }
              if (role !== 'admin' && item.path === '/super-admin') return false;
              if (role === 'accountant' && !accountantMayOpen(item.path)) return false;
              return canOpen(user, item.path);
            });
            return { ...section, items };
          })
          .filter((section) => section.items.length > 0)
          .map((section, sIdx) => (
            <motion.div
              key={section.label}
              initial={{ opacity: 0, x: -16 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.3, delay: sIdx * 0.1 }}
            >
              <p className="text-stone-500 text-[10px] font-bold uppercase tracking-[0.15em] px-3 mb-2 font-label">
                {section.label}
              </p>
              <div className="space-y-1">
                {section.items.map((item) => (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    onClick={(e) => handleNavClick(e, item.path)}
                    className={({ isActive }) => {
                      // NavLink ignores the query string, so "/job-cards" and
                      // "/job-cards?quick=true" would both light up; check it here.
                      const [, query] = item.path.split('?');
                      const isQuick = new URLSearchParams(location.search).get('quick') === 'true';
                      const active = isActive && (query ? location.search.includes(query) : !(item.path === '/job-cards' && isQuick));
                      return active
                        ? 'sidebar-link active'
                        : 'sidebar-link text-stone-300/80 hover:text-white hover:bg-white/5';
                    }}
                  >
                    <span className="material-symbols-outlined text-[20px]">{item.icon}</span>
                    <span className="font-medium text-[13px]">{item.label}</span>
                  </NavLink>
                ))}
              </div>
            </motion.div>
          ))}
      </nav>

      {/* New Job Card Button */}
      {user?.role !== 'technician' && can(user, 'perm_create_job_card') && (
        <div className="px-4 pb-3">
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.97 }}
            onClick={() => navigate('/job-cards/new')}
            className="w-full bg-gradient-to-r from-accent to-accent-light text-white py-3 px-4 rounded-xl font-bold text-sm
                       shadow-lg shadow-accent/20 flex items-center justify-center gap-2 transition-all"
          >
            <span className="material-symbols-outlined text-lg">add_circle</span>
            New Job Card
          </motion.button>
        </div>
      )}

      {/* User Profile */}
      <div className="px-4 pb-5 pt-2 border-t border-white/10">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full bg-primary-light/30 flex items-center justify-center text-white text-sm font-bold">
            {cleanName[0].toUpperCase()}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-white text-xs font-bold truncate">{cleanName}</p>
            <p className="text-stone-400 text-[10px] font-semibold uppercase tracking-wider">
              {user?.role?.replace('_', ' ') || 'Administrator'}
            </p>
          </div>
          <button
            onClick={logout}
            className="p-2 text-stone-500 hover:text-red-400 transition-colors rounded-lg hover:bg-white/5"
            title="Logout"
          >
            <span className="material-symbols-outlined text-lg">logout</span>
          </button>
        </div>
      </div>
    </aside>
    </>
  );
}
