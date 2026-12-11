const WORDPRESS_SITE_URL = process.env.VITE_WORDPRESS_SITE_URL || 'https://blog.linwilder.com';
const RESOURCES = new Set(['posts', 'categories']);
const FORWARDED_HEADERS = ['x-wp-total', 'x-wp-totalpages'];
const UPSTREAM_TIMEOUT_MS = 25000;

// Readers get Vercel's cached copy straight away. Once it is five minutes old,
// Vercel refetches it from WordPress in the background, so the blog's slow
// host only delays that refresh, never a reader.
const CACHE_CONTROL = 'public, s-maxage=300, stale-while-revalidate=86400';

function sendError(res, status, message) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json({ error: message });
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendError(res, 405, 'Method not allowed');
    return;
  }

  const query = new URL(req.url, 'http://localhost').searchParams;
  const resource = query.get('resource');

  if (!RESOURCES.has(resource)) {
    sendError(res, 400, 'Unsupported resource');
    return;
  }

  query.delete('resource');
  const upstream = new URL(`/wp-json/wp/v2/${resource}`, WORDPRESS_SITE_URL);
  upstream.search = query.toString();

  let response;
  let body;

  try {
    response = await fetch(upstream, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    body = await response.text();
  } catch {
    sendError(res, 502, 'WordPress did not respond in time');
    return;
  }

  for (const name of FORWARDED_HEADERS) {
    const value = response.headers.get(name);
    if (value) res.setHeader(name, value);
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', response.ok ? CACHE_CONTROL : 'no-store');
  res.status(response.status).send(body);
}
