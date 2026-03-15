/**
 * api/tmdb.js – TMDB API helper
 *
 * Klíčová funkcionalita: pro každé IMDB/TMDB ID vrátí VŠECHNY varianty
 * názvu – česky, slovensky, původní jazyk, anglicky.
 * Sosac pak zkusí každou variantu dokud nenajde shodu.
 *
 * Příklad: Stremio pošle "tt0335438" (Survivor)
 *   → TMDB vrátí: { cs: "Kdo přežije", en: "Survivor", original: "Survivor" }
 *   → Sosac najde "Kdo přežije" ✓
 */

const axios = require('axios');

const TMDB_BASE = 'https://api.themoviedb.org/3';
const HDR = { 'User-Agent': 'StremioSosac/2.1', 'Accept': 'application/json' };

async function tmdbGet(url) {
  const r = await axios.get(url, { headers: HDR, timeout: 10000 });
  return r.data;
}

class TmdbApi {
  constructor(apiKey) {
    this.apiKey = apiKey || '';
  }

  _auth() { return 'api_key=' + this.apiKey; }

  /**
   * Vrátí objekt s VŠEMI dostupnými variantami názvu + rok, sezóna, epizoda.
   *
   * Výstup:
   * {
   *   titles: ['Kdo přežije', 'Survivor'],  // seřazeno: CS/SK první
   *   year:   2000,
   *   season: 1,      // nebo null
   *   episode: 2,     // nebo null
   *   sosacId: null,  // pokud jde o vlastní sosac ID
   * }
   */
  async resolve(rawId, type) {
    // ── Vlastní SOSAC ID – nic nepřekládáme ──────────────────────────────
    if (rawId.startsWith('sosac_m_'))  return { sosacId: rawId.replace('sosac_m_', '') };
    if (rawId.startsWith('sosac_s_'))  return { sosacId: rawId.replace('sosac_s_', '') };
    if (rawId.startsWith('sosac_ep_')) return { sosacEpId: rawId.replace('sosac_ep_', '') };

    // ── Parsování formátu ID ──────────────────────────────────────────────
    let baseId, season = null, episode = null;
    const parts = rawId.split(':');

    if (rawId.startsWith('tmdb:')) {
      baseId  = parts[1];
      season  = parts[2] ? parseInt(parts[2]) : null;
      episode = parts[3] ? parseInt(parts[3]) : null;
    } else if (rawId.startsWith('tt')) {
      baseId  = parts[0];
      season  = parts[1] ? parseInt(parts[1]) : null;
      episode = parts[2] ? parseInt(parts[2]) : null;
    } else {
      return null;
    }

    if (!this.apiKey) {
      console.warn('[tmdb] žádný API klíč – překlad ID nebude fungovat');
      return null;
    }

    try {
      const endpoint = type === 'movie' ? 'movie' : 'tv';
      let tmdbId = null;
      let originalTitle = null;
      let year = null;

      // ── Krok 1: Získat TMDB ID a originální název ──────────────────────

      if (rawId.startsWith('tmdb:')) {
        tmdbId = baseId;
        // Načíst základní info (anglicky = originál)
        const data = await tmdbGet(TMDB_BASE + '/' + endpoint + '/' + tmdbId + '?' + this._auth() + '&language=en-US');
        originalTitle = data.original_title || data.original_name || data.title || data.name || '';
        const dateStr = data.release_date || data.first_air_date || '';
        year = dateStr ? parseInt(dateStr.split('-')[0]) : null;
        console.log('[tmdb] original title: "' + originalTitle + '" (' + year + ')');

      } else {
        // IMDB ID → najít TMDB ID přes /find
        const findData = await tmdbGet(TMDB_BASE + '/find/' + baseId + '?external_source=imdb_id&' + this._auth() + '&language=en-US');
        const results  = type === 'movie'
          ? (findData.movie_results || [])
          : (findData.tv_results   || []);

        if (results.length === 0) {
          console.warn('[tmdb] /find nenašel nic pro ' + baseId);
          return null;
        }

        const r = results[0];
        tmdbId        = r.id;
        originalTitle = r.original_title || r.original_name || r.title || r.name || '';
        const dateStr = r.release_date || r.first_air_date || '';
        year = dateStr ? parseInt(dateStr.split('-')[0]) : null;
        console.log('[tmdb] /find: tmdbId=' + tmdbId + ' original="' + originalTitle + '" (' + year + ')');
      }

      if (!tmdbId) return null;

      // ── Krok 2: Načíst překlady (CS, SK) ──────────────────────────────

      const titlesMap = {};  // lang_code → název

      // Anglický název
      if (originalTitle) titlesMap['original'] = originalTitle;

      // Načíst translations endpoint – obsahuje všechny lokalizace
      try {
        const transData = await tmdbGet(TMDB_BASE + '/' + endpoint + '/' + tmdbId + '/translations?' + this._auth());
        const translations = transData.translations || [];

        for (const t of translations) {
          const lang = t.iso_639_1;       // "cs", "sk", "en", atd.
          const data = t.data || {};
          const locTitle = data.title || data.name || '';
          if (locTitle && lang) {
            titlesMap[lang] = locTitle;
          }
        }

        console.log('[tmdb] dostupné lokalizace: ' + Object.keys(titlesMap).join(', '));
        if (titlesMap['cs']) console.log('[tmdb] CS název: "' + titlesMap['cs'] + '"');
        if (titlesMap['sk']) console.log('[tmdb] SK název: "' + titlesMap['sk'] + '"');

      } catch (e) {
        console.warn('[tmdb] translations endpoint selhal: ' + e.message);
      }

      // ── Krok 3: Sestavit seřazené pole titulů ──────────────────────────
      // Pořadí: CS → SK → originál → EN → ostatní
      // Sosac je česko-slovenský, takže CS/SK jsou nejdůležitější

      const titles = [];
      const addUnique = function(t) {
        if (t && t.trim() && !titles.includes(t.trim())) titles.push(t.trim());
      };

      addUnique(titlesMap['cs']);
      addUnique(titlesMap['sk']);
      addUnique(titlesMap['original']);
      addUnique(titlesMap['en']);

      // Přidat zbývající jazyky jako fallback
      for (const lang of Object.keys(titlesMap)) {
        if (!['cs', 'sk', 'original', 'en'].includes(lang)) {
          addUnique(titlesMap[lang]);
        }
      }

      console.log('[tmdb] finální pořadí hledání: ' + titles.map(function(t){ return '"' + t + '"'; }).join(' → '));

      return { titles, year, season, episode };

    } catch (e) {
      console.error('[tmdb] resolve error: ' + e.message);
      return null;
    }
  }
}

module.exports = { TmdbApi };
