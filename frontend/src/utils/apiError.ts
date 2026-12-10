/** The server's error message from an axios error, or a fallback. */
export function apiError(err: unknown, fallback = 'Something went wrong'): string {
  return (err as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;
}
