// Settings come from whatsapp-agent/.env first, then the CRM backend's backend/.env
// (same database). dotenv never overrides a value that is already set.
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
for (const p of [path.resolve(here, '../.env'), path.resolve(here, '../../backend/.env')]) {
  if (fs.existsSync(p)) dotenv.config({ path: p });
}

const env = (k, d = '') => (process.env[k] ?? d).toString().trim();

export const config = {
  port: Number(env('AUTOMATION_PORT', '4100')),
  // Shared secret between the CRM backend and this service (localhost only)
  secret: env('AUTOMATION_SECRET'),
  authDir: env('WA_AUTH_DIR', path.resolve(here, '../auth_state')),
  db: {
    host: env('DB_HOST', 'localhost'),
    port: Number(env('DB_PORT', '3306')),
    user: env('DB_USER', 'root'),
    password: env('DB_PASS', ''),
    database: env('DB_NAME', 'garage_gms'),
  },
  groq: {
    apiKey: env('GROQ_API_KEY'),
    baseUrl: env('GROQ_BASE_URL', 'https://api.groq.com/openai/v1'),
  },
  // Public URL of the CRM front end, for customer tracking links (same as the backend's BASE_URL)
  publicUrl: env('BASE_URL', env('PUBLIC_URL', 'http://localhost:5173')).replace(/\/$/, ''),
  timezone: env('APP_TZ', 'Asia/Kolkata'),
};

if (!config.secret) {
  console.error('AUTOMATION_SECRET is not set - the CRM cannot talk to this service until it is.');
}
