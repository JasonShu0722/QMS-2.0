export const assetPattern = /^\/assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(js|css)$/;

export async function serveAsset(request, storage, cache, schedule = () => {}) {
  const url = new URL(request.url);
  const miss = { 'Cache-Control': 'no-store' };
  if (url.search || !assetPattern.test(url.pathname)) return new Response(null, { status: 404, headers: miss });
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { ...miss, Allow: 'GET, HEAD' } });
  const head = request.method === 'HEAD';
  const key = new Request(url.href);
  const cached = await cache?.match(key);
  if (cached) return head ? new Response(null, cached) : cached;
  const body = await storage.get(url.pathname, 'arrayBuffer');
  if (!body) return new Response(null, { status: 404, headers: miss });
  const headers = {
    'Content-Type': url.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
  };
  const response = new Response(head ? null : body, { headers });
  if (cache && !head) schedule(cache.put(key, response.clone()).catch(() => {}));
  return response;
}

export default { fetch(request, env, context) {
  return serveAsset(request, env.ASSETS, caches.default, promise => context.waitUntil(promise));
} };
