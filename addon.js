/**
 * addon.js – Stremio Sosac.TV addon
 *
 * Routy (Stremio formát):
 *   GET /configure
 *   GET /:cfg/manifest.json
 *   GET /:cfg/catalog/:type/:id.json
 *   GET /:cfg/catalog/:type/:id/:extra.json    ← search, skip
 *   GET /:cfg/meta/:type/:id.json
 *   GET /:cfg/stream/:type/:id.json            ← id může obsahovat ':' (tt123:1:2)
 *
 * :cfg = base64url( JSON({ sosacUser, sosacPass, streamujUser, streamujPass, ... }) )
 *
 * Express poznámky:
 *   - .json příponu stripujeme ručně z posledního params segmentu
 *   - ID s dvojtečkami (tt123:1:2) fungují, Express je zachytí celé
 */

const express   = require('express');
const path      = require('path');
const NodeCache = require('node-cache');
const { SosacApi, movieToMeta, seriesToMeta, getTitle } = require('./api/sosac');
const { TmdbApi } = require('./api/tmdb');

const app  = express();
const PORT = process.env.PORT || 7000;

// Cache
const cache = new NodeCache({ stdTTL: 300, checkperiod: 60 });

// ─── Helpers ───────────────────────────────────────────────────────────────

function decodeConfig(str) {
  try {
    // Podpora pro base64 i base64url
    const padded = str.replace(/-/g, '+').replace(/_/g, '/');
    const buf = Buffer.from(padded, 'base64');
    return JSON.parse(buf.toString('utf-8'));
  } catch (e) {
    return null;
  }
}

function stripJson(s) {
  return s ? s.replace(/\.json$/, '') : s;
}

// Detekovat HOST z requestu (funguje lokálně i na Fly.io)
function getHost(req) {
  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  const host  = req.headers['x-forwarded-host'] || req.headers.host || ('localhost:' + PORT);
  return proto + '://' + host;
}

function makeApis(cfg) {
  if (!cfg) throw new Error('Neplatná konfigurace');
  if (!cfg.sosacUser || !cfg.sosacPass)       throw new Error('Chybí SOSAC přihlašovací údaje');
  if (!cfg.streamujUser || !cfg.streamujPass) throw new Error('Chybí Streamuj.tv přihlašovací údaje');

  const sosac = new SosacApi({
    sosacDomain:      cfg.sosacDomain      || 'kodi-api.sosac.to',
    sosacUser:        cfg.sosacUser,
    sosacPass:        cfg.sosacPass,
    streamujProvider: cfg.streamujProvider || 'www.streamuj.tv',
    streamujUser:     cfg.streamujUser,
    streamujPass:     cfg.streamujPass,
    location:         cfg.location         || '1',
  });
  const tmdb = new TmdbApi(cfg.tmdbApiKey || '');
  return { sosac, tmdb };
}

// ─── Manifest builder ──────────────────────────────────────────────────────

function buildManifest(cfgStr, host) {
  return {
    id:          'community.sosac.tv',
    version:     '2.1.0',
    name:        '🎬 Sosac.TV',
    description: 'Filmy a seriály s CZ/SK dabingem. Vyžaduje účet sosac.to + streamuj.tv.',
    logo:        host + '/logo.png',
    types:       ['movie', 'series'],
    resources:   ['catalog', 'meta', 'stream'],

    catalogs: [
      { type: 'movie',  id: 'sm-popular',      name: '🔥 Sosac – Oblíbené filmy' },
      { type: 'movie',  id: 'sm-last-added',   name: '🆕 Sosac – Nové filmy' },
      { type: 'movie',  id: 'sm-top-rated',    name: '⭐ Sosac – Nejlepší filmy' },
      { type: 'movie',  id: 'sm-news-popular', name: '📈 Sosac – Nové populární' },
      { type: 'movie',  id: 'sm-dubbing',      name: '🎙️ Sosac – S dabingem' },
      { type: 'movie',  id: 'sm-subtitles',    name: '💬 Sosac – S titulky' },
      {
        type: 'movie', id: 'sm-search', name: '🔍 Sosac – Hledat filmy',
        extra: [{ name: 'search', isRequired: true }],
      },
      { type: 'series', id: 'ss-popular',      name: '🔥 Sosac – Oblíbené seriály' },
      { type: 'series', id: 'ss-last-added',   name: '🆕 Sosac – Nové seriály' },
      { type: 'series', id: 'ss-top-rated',    name: '⭐ Sosac – Nejlepší seriály' },
      { type: 'series', id: 'ss-dubbing',      name: '🎙️ Sosac – S dabingem' },
      {
        type: 'series', id: 'ss-search', name: '🔍 Sosac – Hledat seriály',
        extra: [{ name: 'search', isRequired: true }],
      },
    ],

    behaviorHints: { configurable: true, configurationRequired: false },
  };
}

const MOVIE_MAP = {
  'sm-popular':      'popular',
  'sm-last-added':   'last-added',
  'sm-top-rated':    'top-rated',
  'sm-news-popular': 'news-popular',
  'sm-dubbing':      'news-with-dubbing',
  'sm-subtitles':    'news-with-subtitles',
};

const SERIES_MAP = {
  'ss-popular':    'popular',
  'ss-last-added': 'last-added',
  'ss-top-rated':  'top-rated',
  'ss-dubbing':    'news-with-dubbing',
};

// ─── Middleware ────────────────────────────────────────────────────────────

app.use(express.static(path.join(__dirname, 'public')));

app.use(function(req, res, next) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  next();
});

// JSON content type jen pro .json endpointy
function jsonMiddleware(req, res, next) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  next();
}

// ─── Konfigurační stránka ──────────────────────────────────────────────────

app.get('/', function(req, res) { res.redirect('/configure'); });
app.get('/configure', function(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.sendFile(path.join(__dirname, 'public', 'configure.html'));
});

// ─── Manifest ─────────────────────────────────────────────────────────────

app.get('/manifest.json', jsonMiddleware, function(req, res) {
  res.json({
    id: 'community.sosac.tv', version: '2.1.0', name: '🎬 Sosac.TV',
    description: 'Nakonfigurujte addon na ' + getHost(req) + '/configure',
    types: [], catalogs: [], resources: [],
    behaviorHints: { configurable: true, configurationRequired: true },
  });
});

app.get('/:cfg/manifest.json', jsonMiddleware, function(req, res) {
  const cfg = decodeConfig(req.params.cfg);
  if (!cfg) return res.status(400).json({ error: 'Neplatná konfigurace' });
  res.json(buildManifest(req.params.cfg, getHost(req)));
});

// ─── Catalog ──────────────────────────────────────────────────────────────
//
// Stremio posílá:
//   /{cfg}/catalog/movie/sm-popular.json
//   /{cfg}/catalog/movie/sm-search/search=Matrix.json
//   /{cfg}/catalog/movie/sm-popular/skip=100.json
//

async function handleCatalog(req, res, extraStr) {
  const cfg  = decodeConfig(req.params.cfg);
  const type = req.params.type;
  const id   = stripJson(req.params.id);

  if (!cfg) return res.json({ metas: [] });

  // Parsovat extra segment: "search=Matrix" nebo "search=Matrix&skip=100"
  const extra = {};
  if (extraStr) {
    stripJson(extraStr).split('&').forEach(function(part) {
      const idx = part.indexOf('=');
      if (idx > 0) {
        extra[part.slice(0, idx)] = decodeURIComponent(part.slice(idx + 1));
      }
    });
  }

  const cacheKey = 'cat_' + req.params.cfg + '_' + type + '_' + id + '_' + JSON.stringify(extra);
  const cached = cache.get(cacheKey);
  if (cached) { console.log('[catalog] cache HIT ' + id); return res.json(cached); }

  console.log('[catalog] type=' + type + ' id=' + id + ' extra=' + JSON.stringify(extra));

  try {
    const { sosac } = makeApis(cfg);
    const page = extra.skip ? Math.floor(parseInt(extra.skip) / 100) + 1 : 1;
    let metas = [];

    if (type === 'movie') {
      let items;
      if (id === 'sm-search' && extra.search) {
        items = await sosac.searchMovies(extra.search, page);
      } else if (MOVIE_MAP[id]) {
        items = await sosac.getMovies(MOVIE_MAP[id], page);
      } else {
        console.warn('[catalog] neznámé movie catalog ID: ' + id);
      }
      metas = (items || []).map(movieToMeta).filter(Boolean);
    }

    if (type === 'series') {
      let items;
      if (id === 'ss-search' && extra.search) {
        items = await sosac.searchSeries(extra.search, page);
      } else if (SERIES_MAP[id]) {
        items = await sosac.getSeries(SERIES_MAP[id], page);
      } else {
        console.warn('[catalog] neznámé series catalog ID: ' + id);
      }
      metas = (items || []).map(seriesToMeta).filter(Boolean);
    }

    console.log('[catalog] vráceno ' + metas.length + ' položek');
    const result = { metas: metas };
    cache.set(cacheKey, result, 180);
    res.json(result);

  } catch (e) {
    console.error('[catalog] ERROR:', e.message);
    res.json({ metas: [] });
  }
}

// Bez extra segmentu
app.get('/:cfg/catalog/:type/:id.json', jsonMiddleware, function(req, res) {
  handleCatalog(req, res, null);
});

// S extra segmentem (search, skip)
app.get('/:cfg/catalog/:type/:id/:extra.json', jsonMiddleware, function(req, res) {
  handleCatalog(req, res, req.params.extra);
});

// ─── Meta ──────────────────────────────────────────────────────────────────

app.get('/:cfg/meta/:type/:id.json', jsonMiddleware, async function(req, res) {
  const cfg  = decodeConfig(req.params.cfg);
  const type = req.params.type;
  const id   = stripJson(req.params.id);

  if (!cfg) return res.json({ meta: null });

  const cacheKey = 'meta_' + req.params.cfg + '_' + type + '_' + id;
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  console.log('[meta] type=' + type + ' id=' + id);

  try {
    const { sosac, tmdb } = makeApis(cfg);

    // ── Film ──────────────────────────────────────────────────────────────
    if (type === 'movie') {
      let sosacId, sosacItem;

      if (id.startsWith('sosac_m_')) {
        sosacId = id.replace('sosac_m_', '');
        sosacItem = await sosac.getMovie(sosacId);
      } else {
        const resolved = await tmdb.resolve(id, 'movie');
        if (!resolved || (!resolved.titles && !resolved.sosacId)) {
          console.warn('[meta] TMDB resolve failed pro id=' + id);
          return res.json({ meta: null });
        }
        if (resolved.sosacId) {
          sosacItem = await sosac.getMovie(resolved.sosacId);
        } else {
          const match = await sosac.findBestMatch('movies', resolved.titles, resolved.year);
          if (!match) {
            console.warn('[meta] Sosac match nenalezen pro ' + JSON.stringify(resolved.titles));
            return res.json({ meta: null });
          }
          sosacItem = match;
        }
      }

      if (!sosacItem) return res.json({ meta: null });

      const meta = movieToMeta(sosacItem);
      if (!meta) return res.json({ meta: null });

      // Zachovat původní ID (IMDB/TMDB) pro Stremio
      if (!id.startsWith('sosac_')) meta.id = id;

      const result = { meta: meta };
      cache.set(cacheKey, result, 600);
      return res.json(result);
    }

    // ── Seriál ────────────────────────────────────────────────────────────
    if (type === 'series') {
      let sosacId;

      if (id.startsWith('sosac_s_')) {
        sosacId = id.replace('sosac_s_', '');
      } else {
        const resolved = await tmdb.resolve(id, 'series');
        if (!resolved || (!resolved.titles && !resolved.sosacId)) {
          console.warn('[meta] TMDB resolve failed pro id=' + id);
          return res.json({ meta: null });
        }
        if (resolved.sosacId) {
          sosacId = resolved.sosacId;
        } else {
          const match = await sosac.findBestMatch('series', resolved.titles, resolved.year);
          if (!match) {
            console.warn('[meta] Sosac match nenalezen pro ' + JSON.stringify(resolved.titles));
            return res.json({ meta: null });
          }
          sosacId = String(match._id);
        }
      }

      const data = await sosac.getSerialDetail(sosacId);
      if (!data || !data.info) return res.json({ meta: null });

      const meta = seriesToMeta(data.info);
      if (!meta) return res.json({ meta: null });

      if (!id.startsWith('sosac_')) meta.id = id;

      // Sestavit epizody
      const videos = [];
      const seasons = Object.keys(data)
        .filter(function(k) { return k !== 'info' && !isNaN(parseInt(k)); })
        .sort(function(a, b) { return parseInt(a) - parseInt(b); });

      for (const season of seasons) {
        const eps = Object.keys(data[season])
          .filter(function(k) { return !isNaN(parseInt(k)); })
          .sort(function(a, b) { return parseInt(a) - parseInt(b); });

        for (const ep of eps) {
          const epi     = data[season][ep];
          if (!epi || !epi._id) continue;
          const epTitle = getTitle(epi, 'cs') || getTitle(epi, 'en') || ('Epizoda ' + ep);
          const sNum    = String(season).padStart(2, '0');
          const eNum    = String(ep).padStart(2, '0');

          videos.push({
            id:        'sosac_ep_' + epi._id,
            title:     sNum + 'x' + eNum + ' – ' + epTitle,
            season:    parseInt(season),
            episode:   parseInt(ep),
            released:  epi.r ? new Date(epi.r).toISOString() : undefined,
            overview:  epi.p || '',
            thumbnail: epi.ie || epi.i || '',
          });
        }
      }

      meta.videos = videos;
      console.log('[meta] seriál "' + meta.name + '" má ' + videos.length + ' epizod');

      const result = { meta: meta };
      cache.set(cacheKey, result, 600);
      return res.json(result);
    }

    res.json({ meta: null });

  } catch (e) {
    console.error('[meta] ERROR:', e.message);
    res.json({ meta: null });
  }
});

// ─── Stream ────────────────────────────────────────────────────────────────
//
// id formáty od Stremio:
//   sosac_m_999         → vlastní movie ID
//   sosac_ep_999        → vlastní episode ID
//   sosac_s_999         → vlastní series ID (bez epizody – přeskočíme)
//   tt1234567           → IMDB movie
//   tt1234567:1:2       → IMDB series, season 1, episode 2
//   tmdb:12345          → TMDB movie
//   tmdb:12345:1:2      → TMDB series, season 1, episode 2
//

app.get('/:cfg/stream/:type/:id.json', jsonMiddleware, async function(req, res) {
  const cfg  = decodeConfig(req.params.cfg);
  const type = req.params.type;
  const id   = stripJson(req.params.id);

  if (!cfg) return res.json({ streams: [] });

  const cacheKey = 'stream_' + req.params.cfg + '_' + type + '_' + id;
  const cached = cache.get(cacheKey);
  if (cached) { console.log('[stream] cache HIT ' + id); return res.json(cached); }

  console.log('[stream] type=' + type + ' id=' + id);

  try {
    const { sosac, tmdb } = makeApis(cfg);
    let linkId = null;

    // ── Film ──────────────────────────────────────────────────────────────
    if (type === 'movie') {
      let sosacItem;

      if (id.startsWith('sosac_m_')) {
        sosacItem = await sosac.getMovie(id.replace('sosac_m_', ''));
      } else {
        const resolved = await tmdb.resolve(id, 'movie');
        if (!resolved) { console.warn('[stream] TMDB resolve fail: ' + id); return res.json({ streams: [] }); }

        if (resolved.sosacId) {
          sosacItem = await sosac.getMovie(resolved.sosacId);
        } else if (resolved.titles && resolved.titles.length > 0) {
          const match = await sosac.findBestMatch('movies', resolved.titles, resolved.year);
          if (!match) { console.warn('[stream] nenalezena shoda pro ' + JSON.stringify(resolved.titles)); return res.json({ streams: [] }); }
          sosacItem = match;
        }
      }

      if (!sosacItem) return res.json({ streams: [] });
      linkId = sosacItem.l;
      console.log('[stream] film linkId=' + linkId);
    }

    // ── Seriál / Epizoda ──────────────────────────────────────────────────
    if (type === 'series') {

      if (id.startsWith('sosac_ep_')) {
        // Přímé epizoda ID – nejjednodušší
        const epId = id.replace('sosac_ep_', '');
        const epi  = await sosac.getEpisode(epId);
        linkId = epi && epi.l;
        console.log('[stream] epizoda linkId=' + linkId);

      } else if (id.startsWith('sosac_s_')) {
        // Series bez epizody – nemáme co přehrát
        console.warn('[stream] series ID bez epizody: ' + id);
        return res.json({ streams: [] });

      } else {
        // IMDB/TMDB formát: "tt1234567:1:2" nebo "tmdb:12345:1:2"
        const resolved = await tmdb.resolve(id, 'series');
        if (!resolved) { console.warn('[stream] TMDB resolve fail: ' + id); return res.json({ streams: [] }); }

        console.log('[stream] resolved series: ' + JSON.stringify(resolved.titles) + ' s' + resolved.season + 'e' + resolved.episode);

        let sosacSerialId;
        if (resolved.sosacId) {
          sosacSerialId = resolved.sosacId;
        } else if (resolved.titles && resolved.titles.length > 0) {
          const match = await sosac.findBestMatch('series', resolved.titles, resolved.year);
          if (!match) { console.warn('[stream] nenalezena shoda pro ' + JSON.stringify(resolved.titles)); return res.json({ streams: [] }); }
          sosacSerialId = String(match._id);
        }

        if (!sosacSerialId) return res.json({ streams: [] });

        const detail = await sosac.getSerialDetail(sosacSerialId);
        if (!detail) return res.json({ streams: [] });

        if (resolved.season && resolved.episode) {
          const epi = detail[String(resolved.season)] && detail[String(resolved.season)][String(resolved.episode)];
          if (epi) {
            linkId = epi.l;
            console.log('[stream] epizoda s' + resolved.season + 'e' + resolved.episode + ' linkId=' + linkId);
          } else {
            console.warn('[stream] epizoda s' + resolved.season + 'e' + resolved.episode + ' nenalezena v detailu seriálu');
          }
        }
      }
    }

    if (!linkId) {
      console.warn('[stream] žádné linkId – vracím prázdné streams');
      return res.json({ streams: [] });
    }

    const rawStreams = await sosac.getStreams(linkId);
    const streams    = SosacApi.buildStremioStreams(rawStreams);

    console.log('[stream] vráceno ' + streams.length + ' streamů');
    const result = { streams: streams };
    cache.set(cacheKey, result, 90);
    res.json(result);

  } catch (e) {
    console.error('[stream] ERROR:', e.message);
    res.json({ streams: [] });
  }
});

// ─── Spuštění ──────────────────────────────────────────────────────────────

app.listen(PORT, '0.0.0.0', function() {
  console.log('\n✅  Sosac Stremio addon běží na portu ' + PORT);
  console.log('🌐  Konfigurace: http://localhost:' + PORT + '/configure');
  console.log('📋  Manifest:    http://localhost:' + PORT + '/manifest.json\n');
});
