import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import type { Permissions } from '../utils/permissions';
import api from '../api/axios';
import { showToast } from '../components/shared/Toast';

interface User {
  id: number;
  username: string;
  full_name: string;
  role: string;
  permissions?: Permissions;
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  login: (token: string, user: User) => void;
  logout: () => void;
  isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const savedToken = localStorage.getItem('gms_token');
    const savedUser = localStorage.getItem('gms_user');
    const savedLoginTime = localStorage.getItem('gms_login_time');
    
    if (savedToken && savedUser && savedLoginTime) {
      const elapsed = Date.now() - parseInt(savedLoginTime, 10);
      const threeHours = 3 * 60 * 60 * 1000;
      if (elapsed >= threeHours) {
        localStorage.removeItem('gms_token');
        localStorage.removeItem('gms_user');
        localStorage.removeItem('gms_login_time');
      } else {
        setToken(savedToken);
        setUser(JSON.parse(savedUser));
        // Pick up role/permission changes made in Super Admin since this login
        api.get('/auth/me').then((res) => {
          const fresh = { ...JSON.parse(savedUser), ...res.data };
          localStorage.setItem('gms_user', JSON.stringify(fresh));
          setUser(fresh);
        }).catch(() => {});
      }
    }
    setLoading(false);
  }, []);

  // The login lasts 3 hours from the last token. While the user keeps working, the token is
  // renewed (up to 12 hours after signing in); 5 minutes before an idle logout a warning shows.
  useEffect(() => {
    if (!token) return;
    const LIFE = 3 * 60 * 60 * 1000;
    const RENEW_AFTER = 30 * 60 * 1000;
    const WARN_BEFORE = 5 * 60 * 1000;
    const issued = () => parseInt(localStorage.getItem('gms_login_time') || '0', 10) || Date.now();

    const remaining = LIFE - (Date.now() - issued());
    if (remaining <= 0) {
      logout();
      return;
    }

    let renewing = false;
    const onActivity = () => {
      if (renewing || Date.now() - issued() < RENEW_AFTER) return;
      renewing = true;
      api.post('/auth/refresh').then((res) => {
        if (!res.data?.token) return;
        localStorage.setItem('gms_token', res.data.token);
        localStorage.setItem('gms_login_time', String(Date.now()));
        setToken(res.data.token);
      }).catch(() => {}).finally(() => { renewing = false; });
    };
    const events = ['click', 'keydown', 'touchstart'] as const;
    events.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));

    const warnTimer = setTimeout(
      () => showToast('You will be signed out in 5 minutes. Click anywhere to stay signed in.', 'warning'),
      Math.max(0, remaining - WARN_BEFORE));
    const timer = setTimeout(() => logout(), remaining);

    return () => {
      events.forEach((e) => window.removeEventListener(e, onActivity));
      clearTimeout(timer);
      clearTimeout(warnTimer);
    };
  }, [token]);

  const login = (newToken: string, newUser: User) => {
    localStorage.setItem('gms_token', newToken);
    localStorage.setItem('gms_user', JSON.stringify(newUser));
    localStorage.setItem('gms_login_time', String(Date.now()));
    setToken(newToken);
    setUser(newUser);
  };

  const logout = () => {
    localStorage.removeItem('gms_token');
    localStorage.removeItem('gms_user');
    localStorage.removeItem('gms_login_time');
    setToken(null);
    setUser(null);
  };

  if (loading) return null;

  return (
    <AuthContext.Provider value={{ user, token, login, logout, isAuthenticated: !!token }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
