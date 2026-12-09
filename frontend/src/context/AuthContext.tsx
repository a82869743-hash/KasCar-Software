import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import type { Permissions } from '../utils/permissions';
import api from '../api/axios';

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

  useEffect(() => {
    if (!token) return;
    const savedLoginTime = localStorage.getItem('gms_login_time');
    if (!savedLoginTime) return;

    const elapsed = Date.now() - parseInt(savedLoginTime, 10);
    const threeHours = 3 * 60 * 60 * 1000;
    const remaining = threeHours - elapsed;

    if (remaining <= 0) {
      logout();
      return;
    }

    const timer = setTimeout(() => {
      logout();
    }, remaining);

    return () => clearTimeout(timer);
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
