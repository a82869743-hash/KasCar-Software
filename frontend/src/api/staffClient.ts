// API client for the staff link (/attend). It has its own login (mobile + PIN), kept apart from the office
// login, and never redirects to /login: the staff page shows its own login form when the token is gone.
import axios from 'axios';

export const STAFF_TOKEN_KEY = 'kascar_staff_token';

const staffApi = axios.create({ baseURL: import.meta.env.VITE_API_URL || 'http://localhost:5000/api' });

staffApi.interceptors.request.use((config) => {
  const t = localStorage.getItem(STAFF_TOKEN_KEY);
  if (t) config.headers.Authorization = `Bearer ${t}`;
  // Some hosts (cPanel) block PATCH / PUT / DELETE: send them as POST with an override header.
  const method = (config.method || '').toUpperCase();
  if (method === 'PATCH' || method === 'DELETE' || method === 'PUT') {
    config.headers['X-HTTP-Method-Override'] = method;
    config.method = 'post';
    if (method === 'DELETE' && !config.data) config.data = {};
  }
  return config;
});

export default staffApi;
