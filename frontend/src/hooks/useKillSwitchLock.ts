import { useState, useEffect, useCallback } from 'react';

const CLICK_LIMIT = 200;
const ALL_MODULES = [
  'estimate_jobs',
  'cash_ledger',
  'daily_report',
  'customer_payments',
  'accounts',
  'staff_ledger'
];

export function useKillSwitchLock(moduleName: string) {
  const countKey = `gms_killswitch_clicks_${moduleName}`;
  const lockKey = `gms_killswitch_locked_${moduleName}`;

  const [clickCount, setClickCount] = useState<number>(() => {
    const saved = localStorage.getItem(countKey);
    return saved ? parseInt(saved, 10) : 0;
  });

  const [isLocked, setIsLocked] = useState<boolean>(() => {
    return localStorage.getItem(lockKey) === 'true';
  });

  // Sync state with localStorage and global window events
  useEffect(() => {
    const syncState = () => {
      const locked = localStorage.getItem(lockKey) === 'true';
      const clicks = parseInt(localStorage.getItem(countKey) || '0', 10);
      setIsLocked(locked);
      setClickCount(clicks);
    };

    syncState();
    window.addEventListener('storage', syncState);
    window.addEventListener('gms_killswitch_updated', syncState);
    return () => {
      window.removeEventListener('storage', syncState);
      window.removeEventListener('gms_killswitch_updated', syncState);
    };
  }, [lockKey, countKey]);

  // Lock all financial & report modules simultaneously
  const lockAllModules = useCallback(() => {
    ALL_MODULES.forEach(mod => {
      localStorage.setItem(`gms_killswitch_locked_${mod}`, 'true');
      localStorage.setItem(`gms_killswitch_clicks_${mod}`, '0');
    });
    setIsLocked(true);
    setClickCount(0);
    window.dispatchEvent(new Event('gms_killswitch_updated'));
  }, []);

  // Toggle lock immediately (Killswitch action)
  const toggleLock = useCallback(() => {
    const current = localStorage.getItem(lockKey) === 'true';
    if (!current) {
      lockAllModules();
    } else {
      localStorage.setItem(lockKey, 'false');
      localStorage.setItem(countKey, '0');
      setIsLocked(false);
      setClickCount(0);
      window.dispatchEvent(new Event('gms_killswitch_updated'));
    }
  }, [lockAllModules, lockKey, countKey]);

  // Increment counter towards unlock target (200 clicks)
  const registerClick = useCallback(() => {
    const currentClicks = parseInt(localStorage.getItem(countKey) || '0', 10) + 1;
    if (currentClicks >= CLICK_LIMIT) {
      localStorage.setItem(lockKey, 'false');
      localStorage.setItem(countKey, '0');
      setIsLocked(false);
      setClickCount(0);
    } else {
      localStorage.setItem(countKey, String(currentClicks));
      setClickCount(currentClicks);
    }
    window.dispatchEvent(new Event('gms_killswitch_updated'));
  }, [countKey, lockKey]);

  const resetLock = useCallback(() => {
    localStorage.setItem(lockKey, 'false');
    localStorage.setItem(countKey, '0');
    setIsLocked(false);
    setClickCount(0);
    window.dispatchEvent(new Event('gms_killswitch_updated'));
  }, [countKey, lockKey]);

  return {
    clickCount,
    isLocked,
    toggleLock,
    lockAllModules,
    registerClick,
    resetLock,
    remainingClicks: Math.max(0, CLICK_LIMIT - clickCount),
    clickLimit: CLICK_LIMIT
  };
}
