import axios from 'axios';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || 'http://localhost:5000/api',
});

// Request interceptor — attach JWT + method override for cPanel compatibility
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('gms_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  
  // cPanel Apache blocks PATCH/DELETE methods. Send as POST with override header.
  const method = (config.method || '').toUpperCase();
  if (method === 'PATCH' || method === 'DELETE' || method === 'PUT') {
    config.headers['X-HTTP-Method-Override'] = method;
    config.method = 'post';
    // For DELETE requests that have no body, send empty object
    if (method === 'DELETE' && !config.data) {
      config.data = {};
    }
  }
  
  return config;
});

// Response interceptor — handle 401 (auto logout)
let isRedirecting = false;
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const reqUrl = error.config?.url || '';
    // Don't redirect on login attempts — let the Login page handle its own errors
    const isLoginRequest = reqUrl.includes('/auth/login');

    if (error.response?.status === 401 && !isLoginRequest && !isRedirecting) {
      console.warn('401 Unauthorized - clearing session');
      isRedirecting = true;
      localStorage.removeItem('gms_token');
      localStorage.removeItem('gms_user');
      // Debounce: only redirect once, prevent cascade from parallel 401s
      setTimeout(() => {
        window.location.href = '/login';
      }, 100);
    }
    return Promise.reject(error);
  }
);

export default api;
