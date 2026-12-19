const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const categories = new Map([['restaurants', 'restaurants'], ['food', 'food markets and dining'], ['wine', 'wineries and wine bars']]);

router.get('/places', rateLimit({ windowMs: 60000, max: 12, standardHeaders: true, legacyHeaders: false }),
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const category = categories.get(req.query.category);
    const region = typeof req.query.region === 'string' && req.query.region.trim();
    const term = req.query.term ?? '';
    if (!category || !region || region.length < 2 || region.length > 100 || typeof term !== 'string' || term.length > 80) {
      return res.status(400).json({ error: 'Choose a category and enter a city or region.' });
    }
    const key = process.env.GOOGLE_PLACES_API_KEY || process.env.GOOGLE_MAPS_API_KEY;
    if (!key) return res.status(503).json({ error: 'Place search is unavailable.' });
    try {
      const result = await fetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST', signal: AbortSignal.timeout(6500),
        headers: {
          'Content-Type': 'application/json', 'X-Goog-Api-Key': key,
          'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.googleMapsUri,places.attributions'
        },
        body: JSON.stringify({ textQuery: [term.trim(), category, 'in', region].filter(Boolean).join(' '), pageSize: 6 })
      });
      if (!result.ok) {
        console.warn('Places search unavailable', result.status);
        return res.status(502).json({ error: 'Place search is temporarily unavailable.' });
      }
      const { places = [] } = await result.json();
      res.json({ places: places.map(place => ({
        name: place.displayName?.text, address: place.formattedAddress,
        url: place.googleMapsUri, sources: place.attributions || []
      })) });
    } catch {
      res.status(503).json({ error: 'Place search is temporarily unavailable.' });
    }
  });
module.exports = router;
