// The server's origin without the /api suffix, e.g. '' in production (same domain)
// or 'http://localhost:5000' in development. Uploaded files are served from /uploads there.
export const SERVER_URL = (import.meta.env.VITE_API_URL || 'http://localhost:5000/api').replace(/\/api\/?$/, '');

// URL for a stored upload path such as 'uploads/media/12/photo.jpg'.
export function uploadUrl(filePath: string): string {
  if (/^https?:\/\//.test(filePath)) return filePath;
  return `${SERVER_URL}/${filePath.replace(/\\/g, '/').replace(/^\/+/, '')}`;
}
