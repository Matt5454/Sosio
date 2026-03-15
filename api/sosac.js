/**
 * api/sosac.js – SOSAC + Streamuj.tv API wrapper
 *
 * Klíčová oprava: streamuj.tv API vrací "přechodné" URL v poli URL[lang][qual].
 * Tyto URL je potřeba fetchnout a PŘEČÍST TĚLO ODPOVĚDI – to je skutečné stream URL.
 * (Identické chování jako get_url() v původním Kodi pluginu plugin.py)
 */

const axios  = require('axios');
const crypto = require('crypto');

const SOSAC_MOVIES_IMG = 'https://movies.sosac.tv/images/75x109/movie-';
const SOSAC_SERIES_IMG = 'http://movies.sosac.tv/images/558x313/serial-';

const QUAL_LABEL = { FHD: '1080p', UHD: '2160p', HD: '720p', SD: '480p', KINORIP: 'KinoRip', TVRIP: 'TVRip' };
const LANG_PRIO  = ['CZ', 'SK', 'EN'];
const QUAL_PRIO  = ['FHD', 'UHD', 'HD', 'SD', 'KINORIP', 'TVRIP'];

const HDR = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
};

// ─── Hash hesel (identické s util.py z Kodi pluginu) ──────────────────────

function sosacHash(user, pass) {
  const step1 = crypto.createHash('md5').update(`${user}:${pass}`).digest('hex');
  return crypto.createHash('md5').update(step1 + 'EWs5yVD4QF2sshGm22EWVa').digest('hex');
}

function streamujHash(pass) {
  return crypto.createHash('md5').update(pass).digest('hex');
}

// ─── HTTP ─────────────────────────────────────────────────────────────────

async function httpGet(url, asText) {
  const r = await axios.get(url, {
    headers: HDR,
    timeout: 15000,
    responseType: asText ? 'text' : 'json',
  });
  return r.data;
}

// ─── Normalizace pro porovnání ─────────────────────────────────────────────

function normalizeTitle(t) {
  return (t || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleScore(sosacTitle, searchTitle) {
  const a = normalizeTitle(sosacTitle);
  const b = normalizeTitle(searchTitle);
  if (!a || !b) return 0;
  if (a === b) return 1.0;
  if (a.startsWith(b) || b.startsWith(a)) return 0.85;
  if (a.includes(b) || b.includes(a)) return 0.75;
  const wa = new Set(a.split(' ').filter(w => w.length > 2));
  const wb = b.split(' ').filter(w => w.length > 2);
  if (wa.size === 0 || wb.length === 0) return 0;
  const shared = wb.filter(w => wa.has(w)).length;
  return shared / Math.max(wa.size, wb.length);
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function getTitle(item, lang) {
  lang = lang || 'cs';
  const n = (item && item.n) || {};
  const t = n[lang] || n.cs || n.en || '';
  return Array.isArray(t) ? (t[0] || '') : (t || '');
}

function getPoster(item) {
  const img = item.ie || item.i || '';
  if (img && !img.includes('defaultnis') && !img.endsWith('.png') && img.startsWith('http')) return img;
  return SOSAC_MOVIES_IMG + item._id + '.jpg';
}

function getSeriesPoster(item) {
  const img = item.i || item.ie || '';
  if (img && !img.includes('defaultnis') && img.startsWith('http')) return img;
  return SOSAC_SERIES_IMG + item._id + '.jpg';
}

function movieToMeta(item) {
  const title = getTitle(item);
  if (!title) return null;
  return {
    id:          'sosac_m_' + item._id,
    type:        'movie',
    name:        title,
    poster:      getPoster(item),
    background:  item.b || undefined,
    year:        item.y ? parseInt(item.y) : undefined,
    description: item.p || '',
    genres:      Array.isArray(item.g) ? item.g : [],
    runtime:     item.dl ? Math.round(item.dl / 60) + ' min' : undefined,
    imdbRating:  item.m  ? String(parseFloat(item.m).toFixed(1)) : undefined,
    director:    Array.isArray(item.s) ? item.s.join(', ') : (item.s || undefined),
    cast:        Array.isArray(item.f) ? item.f : [],
    behaviorHints: { defaultVideoId: 'sosac_m_' + item._id },
    _sosacId: item._id,
    _linkId:  item.l,
  };
}

function seriesToMeta(item) {
  const title = getTitle(item);
  if (!title) return null;
  return {
    id:          'sosac_s_' + item._id,
    type:        'series',
    name:        title,
    poster:      getSeriesPoster(item),
    background:  item.b || undefined,
    year:        item.y ? parseInt(item.y) : undefined,
    description: item.p || '',
    genres:      Array.isArray(item.g) ? item.g : [],
    imdbRating:  item.m ? String(parseFloat(item.m).toFixed(1)) : undefined,
    _sosacId:    item._id,
  };
}

// ─── Hlavní API třída ──────────────────────────────────────────────────────

class SosacApi {
  constructor(opts) {
    this.sosacBase        = 'https://' + (opts.sosacDomain || 'kodi-api.sosac.to') + '/';
    this.streamujBase     = 'https://' + (opts.streamujProvider || 'www.streamuj.tv') + '/json_api_player.php?';
    this.sosacUser        = opts.sosacUser;
    this.sosacPassHash    = sosacHash(opts.sosacUser, opts.sosacPass);
    this.streamujUser     = opts.streamujUser;
    this.streamujPassHash = streamujHash(opts.streamujPass);
    this.location         = (opts.location === '2') ? '2' : '1';
  }

  _auth() {
    return 'username=' + encodeURIComponent(this.sosacUser) + '&password=' + this.sosacPassHash;
  }

  // ── Filmy ────────────────────────────────────────────────────────────────

  async getMovies(listType, page) {
    listType = listType || 'popular';
    page = page || 1;
    const url = this.sosacBase + 'movies/lists/' + listType + '?pocet=100&stranka=' + page + '&' + this._auth();
    console.log('[sosac] GET movies/' + listType + ' p' + page);
    return httpGet(url);
  }

  async searchMovies(query, page) {
    page = page || 1;
    const url = this.sosacBase + 'movies/simple-search?q=' + encodeURIComponent(query) + '&pocet=100&stranka=' + page + '&' + this._auth();
    console.log('[sosac] SEARCH movies: "' + query + '"');
    return httpGet(url);
  }

  async getMovie(id) {
    const url = this.sosacBase + 'movies/' + id + '?' + this._auth();
    console.log('[sosac] GET movie/' + id);
    return httpGet(url);
  }

  // ── Seriály ──────────────────────────────────────────────────────────────

  async getSeries(listType, page) {
    listType = listType || 'popular';
    page = page || 1;
    const url = this.sosacBase + 'serials/lists/' + listType + '?pocet=100&stranka=' + page + '&' + this._auth();
    console.log('[sosac] GET series/' + listType + ' p' + page);
    return httpGet(url);
  }

  async searchSeries(query, page) {
    page = page || 1;
    const url = this.sosacBase + 'serials/simple-search?q=' + encodeURIComponent(query) + '&pocet=100&stranka=' + page + '&' + this._auth();
    console.log('[sosac] SEARCH series: "' + query + '"');
    return httpGet(url);
  }

  async getSerialDetail(id) {
    const url = this.sosacBase + 'serials/' + id + '?' + this._auth();
    console.log('[sosac] GET serial/' + id);
    return httpGet(url);
  }

  async getEpisode(id) {
    const url = this.sosacBase + 'episodes/' + id + '?' + this._auth();
    console.log('[sosac] GET episode/' + id);
    return httpGet(url);
  }

  // ── Hledání nejlepší shody ───────────────────────────────────────────────
  //
  // titles: string nebo pole stringů (seřazeno dle priority – CS první).
  // Každý titul se zkusí jako samostatný vyhledávací dotaz na SOSAC.
  // Vrátí první výsledek s dostatečným skóre shody.
  //

  async findBestMatch(kind, titles, year) {
    // Normalizovat na pole
    const titleList = Array.isArray(titles) ? titles : [titles];
    if (titleList.length === 0) return null;

    console.log('[sosac] findBestMatch kind=' + kind + ' year=' + year
      + ' tituly: ' + titleList.map(function(t){ return '"' + t + '"'; }).join(' | '));

    let globalBest  = null;
    let globalScore = -1;

    for (const searchTitle of titleList) {
      if (!searchTitle || !searchTitle.trim()) continue;

      let results;
      try {
        results = kind === 'movies'
          ? await this.searchMovies(searchTitle)
          : await this.searchSeries(searchTitle);
      } catch (e) {
        console.warn('[sosac] vyhledávání "' + searchTitle + '" selhalo: ' + e.message);
        continue;
      }

      if (!Array.isArray(results) || results.length === 0) {
        console.log('[sosac] "' + searchTitle + '": žádné výsledky');
        continue;
      }

      for (const item of results) {
        // Porovnat hledaný titul s OBĚMA jazykovými verzemi ze sosac
        const csTitle = getTitle(item, 'cs');
        const enTitle = getTitle(item, 'en');

        // Skóre vůči aktuálně hledanému titulu
        const scoreVsSearch = Math.max(
          titleScore(csTitle, searchTitle),
          titleScore(enTitle, searchTitle)
        );

        // Skóre vůči všem variantám (abychom preferovali přesnou shodu)
        const scoreVsAll = Math.max.apply(null, titleList.map(function(t) {
          return Math.max(titleScore(csTitle, t), titleScore(enTitle, t));
        }));

        const score   = Math.max(scoreVsSearch, scoreVsAll);
        const itemYear = item.y ? parseInt(item.y) : null;
        const yearOk   = !year || !itemYear || Math.abs(itemYear - year) <= 1;
        const final    = score * (yearOk ? 1.0 : 0.6);

        if (final > globalScore) {
          globalScore = final;
          globalBest  = item;
        }
      }

      // Pokud máme velmi dobrou shodu (0.9+), nemusíme zkoušet další tituly
      if (globalScore >= 0.9) {
        console.log('[sosac] výborná shoda nalezena při hledání "' + searchTitle + '", přeskakuji zbývající varianty');
        break;
      }
    }

    if (globalBest) {
      const bestName = getTitle(globalBest, 'cs') || getTitle(globalBest, 'en');
      console.log('[sosac] výsledek: "' + bestName + '" (skóre=' + globalScore.toFixed(2) + ', rok=' + (globalBest.y || '?') + ')');
    } else {
      console.log('[sosac] žádná shoda pro: ' + titleList.join(', '));
    }

    return globalScore >= 0.45 ? globalBest : null;
  }

  // ── Streamy ───────────────────────────────────────────────────────────────
  //
  // data.URL[lang][qual] = URL, kterou fetchneme → tělo = skutečné stream URL
  // Identické s get_url(link) v Kodi pluginu.
  //

  async getStreams(linkId) {
    const apiUrl = this.streamujBase
      + 'action=get-video-links&d=18&link=' + linkId
      + '&login=' + encodeURIComponent(this.streamujUser)
      + '&password=' + this.streamujPassHash
      + '&location=' + this.location;

    console.log('[streamuj] get-video-links link=' + linkId);

    let data;
    try {
      data = await httpGet(apiUrl);
    } catch (e) {
      console.error('[streamuj] API error: ' + e.message);
      console.error('[streamuj] URL: ' + apiUrl);
      return [];
    }

    if (!data || !data.URL) {
      console.warn('[streamuj] žádné URL v odpovědi:', JSON.stringify(data || {}).slice(0, 300));
      return [];
    }

    const streams = [];

    for (const lang of Object.keys(data.URL)) {
      const qualKeys    = Object.keys(data.URL[lang]);
      const hasSubs     = qualKeys.includes('subtitles');
      const subLang     = hasSubs ? Object.keys(data.URL[lang].subtitles)[0] : null;
      const subtitleUrl = hasSubs ? data.URL[lang].subtitles[subLang] : null;

      for (const qual of qualKeys) {
        if (qual === 'subtitles') continue;

        const indirectUrl = data.URL[lang][qual];
        if (!indirectUrl || typeof indirectUrl !== 'string') continue;

        // Fetch → tělo odpovědi je skutečné stream URL (text/plain)
        let finalUrl = indirectUrl;
        try {
          const body = await httpGet(indirectUrl, true);
          const candidate = (typeof body === 'string' ? body : String(body)).trim();
          if (candidate.startsWith('http')) {
            finalUrl = candidate;
            console.log('[streamuj] ' + lang + '/' + qual + ' OK → ' + finalUrl.slice(0, 70) + '...');
          } else {
            console.warn('[streamuj] ' + lang + '/' + qual + ': neplatné tělo: ' + candidate.slice(0, 80));
          }
        } catch (e) {
          console.warn('[streamuj] ' + lang + '/' + qual + ' resolve fail: ' + e.message + ' – používám indirect');
        }

        streams.push({ lang: lang.toUpperCase(), quality: qual.toUpperCase(), url: finalUrl, subtitleUrl, subtitleLang: subLang });
      }
    }

    // Seřadit CZ/SK první, pak FHD/HD
    streams.sort(function(a, b) {
      const lpa = LANG_PRIO.indexOf(a.lang);  const lpb = LANG_PRIO.indexOf(b.lang);
      const la  = lpa === -1 ? 99 : lpa;       const lb  = lpb === -1 ? 99 : lpb;
      if (la !== lb) return la - lb;
      const qa = QUAL_PRIO.indexOf(a.quality); const qb = QUAL_PRIO.indexOf(b.quality);
      return (qa === -1 ? 99 : qa) - (qb === -1 ? 99 : qb);
    });

    console.log('[streamuj] celkem ' + streams.length + ' streamů: ' + streams.map(function(s){ return s.lang+'/'+s.quality; }).join(', '));
    return streams;
  }

  static buildStremioStreams(rawStreams) {
    return rawStreams.map(function(s) {
      const qualLabel = QUAL_LABEL[s.quality] || s.quality;
      const subSuffix = s.subtitleUrl ? ' + titulky' : '';
      const result = {
        url:   s.url,
        name:  '🎬 Sosac.TV',
        title: '[' + s.lang + '] ' + qualLabel + subSuffix,
        behaviorHints: { notWebReady: true },
      };
      if (s.subtitleUrl) {
        result.subtitles = [{ lang: s.subtitleLang || 'cze', url: s.subtitleUrl }];
      }
      return result;
    });
  }
}

module.exports = { SosacApi, movieToMeta, seriesToMeta, getTitle };
