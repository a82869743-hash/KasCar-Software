import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { canOpen, accountantMayOpen, homeFor } from './utils/permissions';
import ScrollToTop from './components/shared/ScrollToTop';
import ToastContainer from './components/shared/Toast';
import DemoBanner from './components/shared/DemoBanner';
import { useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import Layout from './components/Layout/Layout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import JobCards from './pages/JobCards';
import JobCardNew from './pages/JobCardNew';
import JobCardEdit from './pages/JobCardEdit';
import PrintView from './pages/PrintView';
import InvoiceTemplate from './pages/InvoiceTemplate';
import Staff from './pages/Staff';
import StaffLedger from './pages/StaffLedger';
import Attendance from './pages/Attendance';
import RecycleBin from './pages/RecycleBin';
import ProductSell from './pages/ProductSell';
import PartsSales from './pages/PartsSales';
import CashLedger from './pages/CashLedger';
import Accounts from './pages/Accounts';
import DailyReport from './pages/DailyReport';
import CarsEarnings from './pages/CarsEarnings';
import InvoiceApprovals from './pages/InvoiceApprovals';
import Parts from './pages/Parts';
import Exports from './pages/Exports';
import PublicJobCardView from './pages/PublicJobCardView';
import PublicDocView from './pages/PublicDocView';
import PublicInspectionReport from './pages/PublicInspectionReport';
import AdvanceBookings from './pages/AdvanceBookings';
import CustomerPayments from './pages/CustomerPayments';
import DataImport from './pages/DataImport';
import EstimateJobs from './pages/EstimateJobs';
import SmsSettings from './pages/SmsSettings';
import SuperAdmin from './pages/SuperAdmin';
import ServiceReminders from './pages/ServiceReminders';
import Warranties from './pages/Warranties';
import ClientBilling from './pages/ClientBilling';
import WhatsApp from './pages/WhatsApp';
import Payroll from './pages/Payroll';
import Expenses from './pages/Expenses';
import Vendors from './pages/Vendors';
import Leads from './pages/Leads';
import Offers from './pages/Offers';
import StaffAttend from './pages/StaffAttend';
import { useScreenProtection } from './utils/useScreenProtection';

const IS_DEMO = import.meta.env.VITE_DEMO_MODE === 'true';

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user } = useAuth();
  const location = useLocation();
  const hasSavedToken = !!localStorage.getItem('gms_token');
  
  if (!isAuthenticated && !hasSavedToken) {
    return <Navigate to="/login" replace />;
  }

  if (user) {
    const role = user.role || 'admin';
    const path = location.pathname;

    // 1. Technician: ONLY dashboard and attendance (and printing)
    if (role === 'technician') {
      const allowedPaths = ['/dashboard', '/attendance', '/print/'];
      const isAllowed = allowedPaths.some(p => path === p || path.startsWith(p));
      if (!isAllowed) {
        return <Navigate to="/dashboard" replace />;
      }
    }

    // 2. Everyone but admin: no Super Admin, and only the pages their role allows.
    //    The accountant also only gets the money pages, and lands on Cars & Earnings.
    if (role !== 'admin') {
      const quick = new URLSearchParams(location.search).get('quick') === 'true';
      const blocked = path === '/super-admin' || path.startsWith('/super-admin/')
        || (role === 'accountant' && !accountantMayOpen(path))
        || !canOpen(user, quick ? `${path}?quick=true` : path);
      if (blocked) {
        const home = homeFor(user);
        if (home && home !== path) return <Navigate to={home} replace />;
        return (
          <div className="min-h-screen flex items-center justify-center p-6 text-center text-sm text-slate-600">
            Your login has no pages yet. Ask the admin to give your role access in Super Admin → Roles.
          </div>
        );
      }
    }
  }

  return <>{children}</>;
}

export default function App() {
  useScreenProtection();

  return (
    <ThemeProvider>
      <BrowserRouter>
        <ScrollToTop />
        {IS_DEMO && <DemoBanner />}
        <Routes>
          {/* Public routes */}
          <Route path="/login" element={<Login />} />
          <Route path="/track/:token" element={<PublicJobCardView />} />
          <Route path="/view/:token" element={<PublicDocView />} />
          <Route path="/inspection/:token/:which" element={<PublicInspectionReport />} />
          {/* Staff attendance link (own PIN login, opened on staff phones) */}
          <Route path="/attend" element={<StaffAttend />} />

          {/* Print view — standalone page outside Layout */}
          <Route
            path="/print/:id"
            element={
              <ProtectedRoute>
                <PrintView />
              </ProtectedRoute>
            }
          />
          <Route
            path="/invoice/:id"
            element={
              <ProtectedRoute>
                <InvoiceTemplate />
              </ProtectedRoute>
            }
          />

          {/* Protected routes inside Layout */}
          <Route
            element={
              <ProtectedRoute>
                <Layout />
              </ProtectedRoute>
            }
          >
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/job-cards" element={<JobCards />} />
            <Route path="/job-cards/new" element={<JobCardNew />} />
            <Route path="/job-cards/:id" element={<JobCardEdit />} />
            <Route path="/job-cards/:id/edit" element={<JobCardEdit />} />
            <Route path="/staff" element={<Staff />} />
            <Route path="/staff-ledger" element={<StaffLedger />} />
            <Route path="/attendance" element={<Attendance />} />
            <Route path="/salary" element={<Payroll />} />
            <Route path="/expenses" element={<Expenses />} />
            <Route path="/vendors" element={<Vendors />} />
            <Route path="/leads" element={<Leads />} />
            <Route path="/offers" element={<Offers />} />
            <Route path="/recycle-bin" element={<RecycleBin />} />
            <Route path="/product-sell" element={<ProductSell />} />
            <Route path="/cash-ledger" element={<CashLedger />} />
            <Route path="/accounts" element={<Accounts />} />
            <Route path="/daily-report" element={<DailyReport />} />
            <Route path="/cars-earnings" element={<CarsEarnings />} />
            <Route path="/invoice-approvals" element={<InvoiceApprovals />} />
            <Route path="/parts-sales" element={<PartsSales />} />
            <Route path="/parts" element={<Parts />} />
            <Route path="/exports" element={<Exports />} />
            <Route path="/estimate-jobs" element={<EstimateJobs />} />
            <Route path="/advance-bookings" element={<AdvanceBookings />} />
            <Route path="/service-reminders" element={<ServiceReminders />} />
            <Route path="/warranties" element={<Warranties />} />
            <Route path="/customer-payments" element={<CustomerPayments />} />
            <Route path="/client-billing" element={<ClientBilling />} />
            <Route path="/whatsapp" element={<WhatsApp />} />
            <Route path="/data-import" element={<DataImport />} />
            <Route path="/settings/sms" element={<SmsSettings />} />
            <Route path="/super-admin" element={<SuperAdmin />} />
          </Route>

          {/* Default redirect */}
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
        <ToastContainer />
      </BrowserRouter>
    </ThemeProvider>
  );
}
