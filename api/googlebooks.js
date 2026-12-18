// Forwards to the Google Books API, adding the API key when one is set
// (without one, requests share a small public quota).
export default async function handler(req, res) {
  const params = { ...req.query };
  const proxyPath = params.__path || '';
  delete params.__path;
  if (process.env.GOOGLE_BOOKS_API_KEY) params.key = process.env.GOOGLE_BOOKS_API_KEY;
  const qs = new URLSearchParams(params).toString();
  try {
    const response = await fetch(`https://www.googleapis.com/books/v1/${proxyPath}${qs ? `?${qs}` : ''}`);
    res.status(response.status).setHeader('Content-Type', 'application/json').send(await response.text());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
