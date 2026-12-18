// Forwards to the Metron comics database (metron.cloud), adding the API token.
export default async function handler(req, res) {
  if (!process.env.METRON_API_TOKEN) return res.status(503).json({ error: 'METRON_API_TOKEN is not set' });
  const params = { ...req.query };
  const proxyPath = params.__path || '';
  delete params.__path;
  const qs = new URLSearchParams(params).toString();
  try {
    const response = await fetch(`https://metron.cloud/api/${proxyPath}${qs ? `?${qs}` : ''}`, {
      headers: { Authorization: `Bearer ${process.env.METRON_API_TOKEN}`, 'User-Agent': 'ComicPath/1.0' },
    });
    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) res.setHeader('Retry-After', retryAfter);
    res.status(response.status).setHeader('Content-Type', 'application/json').send(await response.text());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
