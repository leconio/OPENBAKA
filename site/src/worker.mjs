// Pages also assigns provider hostnames. Set PUBLIC_HOST to serve one custom hostname.
export default {
  async fetch(request, env) {
    if (env.PUBLIC_HOST && new URL(request.url).hostname !== env.PUBLIC_HOST)
      return new Response('This address is no longer available.', {
        status: 410,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    return env.ASSETS.fetch(request);
  },
};
