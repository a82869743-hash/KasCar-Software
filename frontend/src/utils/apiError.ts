type ErrLike = { response?: { status?: number; data?: { error?: string } } };

/** The server's error message from an axios error, or a fallback. */
export function apiError(err: unknown, fallback = 'Something went wrong'): string {
  const r = (err as ErrLike)?.response;
  if (r?.data?.error) return r.data.error;
  // The web server itself refused a big upload (no JSON reply)
  if (r?.status === 413) return 'This file is too big for the server. Record a shorter video (about 1 minute) and try again.';
  return fallback;
}
