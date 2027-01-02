// A stand-in for the two services the API calls for Flash's Location sticker, for the browser tests
// only: the place search (Photon's `/reverse` and `/api`) and the OSM tile server (`/tiles/z/x/y.png`).
// The real services are never called from tests. No dependency: `node fake-places.mjs`.
//
//   PLACES_SEARCH_URL=http://127.0.0.1:2322   TILES_URL=http://127.0.0.1:2322/tiles
//
// `GET /__requests` lists what the API asked (path and query, in order) and `DELETE /__requests`
// clears it, so a test can check what left the API: a position of at most three decimals, and no more.
import { createServer } from 'node:http';

const PORT = Number(process.env.E2E_PLACES_PORT ?? 2322);

/** A 1 by 1 PNG (the API accepts any body that starts with the PNG signature). */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** Places, by the name a search looks for. The ids are the fake's own. */
const CATALOGUE = [
  { id: 910001, key: 'amenity', value: 'cafe', name: 'Cafe Sol E2E', city: 'Madrid' },
  { id: 910002, key: 'amenity', value: 'bar', name: 'Bar Luna E2E', city: 'Madrid' },
  { id: 910003, key: 'tourism', value: 'museum', name: 'Museo Prado E2E', city: 'Madrid' },
];

const feature = (place, lon, lat) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lon, lat] },
  properties: {
    osm_type: 'N',
    osm_id: place.id,
    osm_key: place.key,
    osm_value: place.value,
    name: place.name,
    city: place.city,
  },
});

const seen = [];

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://fake');
  const json = (status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  if (url.pathname === '/__requests') {
    if (request.method === 'DELETE') seen.length = 0;
    return json(200, seen);
  }
  seen.push(`${url.pathname}${url.search}`);
  if (url.pathname === '/reverse') {
    const lat = Number(url.searchParams.get('lat'));
    const lon = Number(url.searchParams.get('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json(400, {});
    // The two nearest places, a few metres from the position asked.
    return json(200, {
      type: 'FeatureCollection',
      features: CATALOGUE.slice(0, 2).map((place, at) =>
        feature(place, lon + 0.0002 * (at + 1), lat + 0.0001 * (at + 1)),
      ),
    });
  }
  if (url.pathname === '/api') {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const found = CATALOGUE.filter((place) => place.name.toLowerCase().includes(q));
    return json(200, {
      type: 'FeatureCollection',
      features: found.map((place) => feature(place, -3.7038, 40.4168)),
    });
  }
  if (/^\/tiles\/\d+\/\d+\/\d+\.png$/.test(url.pathname)) {
    response.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': PNG.length,
      'Cache-Control': 'max-age=3600',
    });
    return response.end(PNG);
  }
  return json(404, {});
}).listen(PORT, '127.0.0.1', () => {
  console.log(`fake places upstream on http://127.0.0.1:${PORT}`);
});
