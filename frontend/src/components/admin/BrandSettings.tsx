import { useState } from 'react';
import api from '../../api/axios';
import { showToast } from '../shared/Toast';
import { apiError } from '../../utils/apiError';
import { SERVER_URL } from '../../utils/serverUrl';

interface Props {
  settings: Record<string, string>;
  onChange: (key: string, value: string) => void;
}

const label = 'text-xs font-bold text-on-surface-variant uppercase block mb-1.5';

/** Bank / UPI, logo and printed terms — the parts of Business Profile printed on documents. */
export default function BrandSettings({ settings, onChange }: Props) {
  const [logoStamp, setLogoStamp] = useState(() => Date.now());
  const [logoMissing, setLogoMissing] = useState(false);
  const [uploading, setUploading] = useState(false);

  const field = (key: string, title: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div>
      <label className={label}>{title}</label>
      <input className="form-input" value={settings[key] || ''} onChange={(e) => onChange(key, e.target.value)} {...props} />
    </div>
  );

  const uploadLogo = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { showToast('Logo must be under 2 MB', 'warning'); return; }
    const fd = new FormData();
    fd.append('logo', file);
    setUploading(true);
    try {
      await api.post('/settings/logo', fd);
      setLogoMissing(false);
      setLogoStamp(Date.now());
      showToast('Logo saved', 'success');
    } catch (err) {
      showToast(apiError(err, 'Could not save the logo'), 'error');
    } finally {
      setUploading(false);
    }
  };

  const removeLogo = async () => {
    if (!window.confirm('Remove the logo from printed documents?')) return;
    try {
      await api.delete('/settings/logo');
      setLogoMissing(true);
      showToast('Logo removed', 'success');
    } catch (err) {
      showToast(apiError(err, 'Could not remove the logo'), 'error');
    }
  };

  return (
    <>
      <div className="glass-card-solid p-6 space-y-5">
        <h3 className="font-headline text-xl font-bold text-on-surface border-b pb-3 flex items-center gap-2">
          <span className="material-symbols-outlined text-primary">account_balance</span>
          Bank & UPI (printed on invoices)
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          {field('bank_name', 'Bank Name')}
          {field('bank_account', 'Account Number', { inputMode: 'numeric' })}
          {field('bank_ifsc', 'IFSC Code', { className: 'form-input uppercase', maxLength: 11 })}
          {field('upi_id', 'UPI ID (for the pay QR)', { placeholder: 'name@bank' })}
        </div>
        <p className="text-xs text-on-surface-variant">Leave a box empty to leave it off the invoice.</p>
      </div>

      <div className="glass-card-solid p-6 space-y-4">
        <h3 className="font-headline text-xl font-bold text-on-surface border-b pb-3 flex items-center gap-2">
          <span className="material-symbols-outlined text-primary">image</span>
          Logo
        </h3>
        <div className="flex items-center gap-5 flex-wrap">
          <div className="w-28 h-28 rounded-xl border border-dashed border-outline-variant flex items-center justify-center bg-white overflow-hidden">
            {logoMissing ? (
              <span className="text-xs text-on-surface-variant">No logo</span>
            ) : (
              <img
                src={`${SERVER_URL}/uploads/logo.png?v=${logoStamp}`}
                alt="Logo"
                className="max-w-full max-h-full object-contain"
                onError={() => setLogoMissing(true)}
              />
            )}
          </div>
          <div className="space-y-2">
            <label className="btn-secondary cursor-pointer inline-flex items-center gap-2">
              <span className="material-symbols-outlined text-base">upload</span>
              {uploading ? 'Uploading…' : logoMissing ? 'Upload logo' : 'Change logo'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                disabled={uploading}
                onChange={(e) => { uploadLogo(e.target.files?.[0]); e.target.value = ''; }}
              />
            </label>
            {!logoMissing && (
              <button type="button" onClick={removeLogo} className="block text-xs font-bold text-red-600 hover:underline">
                Remove logo
              </button>
            )}
            <p className="text-xs text-on-surface-variant">PNG, JPG or WEBP, under 2 MB. Saved straight away.</p>
          </div>
        </div>
      </div>

      <div className="glass-card-solid p-6 space-y-5">
        <h3 className="font-headline text-xl font-bold text-on-surface border-b pb-3 flex items-center gap-2">
          <span className="material-symbols-outlined text-primary">gavel</span>
          Printed Terms & Footer
        </h3>
        <p className="text-xs text-on-surface-variant">
          One term per line. Write <code className="font-bold">{'{name}'}</code> for the garage name and{' '}
          <code className="font-bold">{'{city}'}</code> for the city. Empty the box to print no terms.
        </p>
        <div>
          <label className={label}>Job card & estimate terms</label>
          <textarea
            rows={5}
            className="form-input text-sm"
            value={settings.doc_terms_jobcard || ''}
            onChange={(e) => onChange('doc_terms_jobcard', e.target.value)}
          />
        </div>
        <div>
          <label className={label}>Invoice terms</label>
          <textarea
            rows={4}
            className="form-input text-sm"
            value={settings.doc_terms_invoice || ''}
            onChange={(e) => onChange('doc_terms_invoice', e.target.value)}
          />
        </div>
        {field('doc_footer', 'Footer line', { placeholder: 'Empty = address | phones | email' })}
      </div>
    </>
  );
}
