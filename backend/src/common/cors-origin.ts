const VERCEL_PRODUCTION_ORIGIN = 'https://nourish-loop-brown.vercel.app';

export function createCorsOriginValidator(frontendUrls?: string) {
  const configuredOrigins = (frontendUrls || 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const allowedOrigins = new Set([
    ...configuredOrigins,
    VERCEL_PRODUCTION_ORIGIN,
  ]);

  return (
    origin: string | undefined,
    callback: (error: Error | null, allow?: boolean) => void,
  ) => {
    if (!origin) {
      callback(null, true);
      return;
    }

    callback(null, allowedOrigins.has(origin.replace(/\/+$/, '')));
  };
}
