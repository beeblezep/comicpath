// Forwards to Open Library (openlibrary.org), which needs no key.
export default async function handler(req, res) {
  const params = { ...req.query };
  const proxyPath = params.__path || '';
  delete params.__path;
  const qs = new URLSearchParams(params).toString();
  try {
    const response = await fetch(`https://openlibrary.org/${proxyPath}${qs ? `?${qs}` : ''}`, {
      headers: { 'User-Agent': 'ComicPath/1.0' },
    });
    res.status(response.status).setHeader('Content-Type', 'application/json').send(await response.text());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
