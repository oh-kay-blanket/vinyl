const previewCache = new Map();
const tracklistCache = new Map();
const tracklistInFlight = new Map();

function sanitize(str) {
  return (str || "")
    .replace(/\s*\(.*?\)\s*/g, " ")
    .replace(/\s*\[.*?\]\s*/g, " ")
    .trim();
}

function normalize(str) {
  return (str || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function normalizeNoThe(str) {
  return normalize((str || "").replace(/^the\s+/i, ""));
}

function buildSearchUrl(params) {
  if (window.location.hostname === "localhost") {
    return `/api/itunes?${params}`;
  }
  return `https://itunes.apple.com/search?${params}`;
}

function buildLookupUrl(params) {
  if (window.location.hostname === "localhost") {
    return `/api/itunes-lookup?${params}`;
  }
  return `https://itunes.apple.com/lookup?${params}`;
}

function formatDuration(ms) {
  if (!ms || Number.isNaN(ms)) return "";
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
}

export async function fetchPreviewUrl(artist, album) {
  const key = `${artist}|||${album}`;
  if (previewCache.has(key)) return previewCache.get(key);

  const query = encodeURIComponent(`${sanitize(artist)} ${sanitize(album)}`);
  const url = buildSearchUrl(`term=${query}&media=music&entity=song&limit=10`);

  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`iTunes API ${res.status}`);
    const data = await res.json();

    const normArtist = normalize(artist);
    const normAlbum = normalize(album);

    // Try to find a track matching both artist and album
    const match = data.results.find((r) => {
      const rArtist = normalize(r.artistName || "");
      const rAlbum = normalize(r.collectionName || "");
      return (
        r.previewUrl &&
        (rArtist.includes(normArtist) || normArtist.includes(rArtist)) &&
        (rAlbum.includes(normAlbum) || normAlbum.includes(rAlbum))
      );
    });

    // Fallback: match artist only
    const fallback =
      match ||
      data.results.find((r) => {
        const rArtist = normalize(r.artistName || "");
        return (
          r.previewUrl &&
          (rArtist.includes(normArtist) || normArtist.includes(rArtist))
        );
      });

    const result = fallback
      ? { previewUrl: fallback.previewUrl, trackName: fallback.trackName }
      : null;

    previewCache.set(key, result);
    return result;
  } catch (err) {
    console.warn("iTunes API error:", err);
    throw err;
  }
}

function pickBestAlbum(results, artist, album, isVarious) {
  const normArtist = normalize(artist);
  const normArtistNoThe = normalizeNoThe(artist);
  const normAlbum = normalize(sanitize(album)) || normalize(album);
  const normAlbumFull = normalize(album);

  const candidates = (results || []).filter((r) => {
    if (!r.collectionId) return false;
    const rArtist = normalize(r.artistName || "");
    const rArtistNoThe = normalizeNoThe(r.artistName || "");
    const rAlbumClean = normalize(sanitize(r.collectionName || ""));
    const rAlbumFull = normalize(r.collectionName || "");

    const albumMatch =
      rAlbumClean === normAlbum ||
      rAlbumFull === normAlbumFull ||
      (normAlbum.length >= 3 &&
        (rAlbumClean.includes(normAlbum) || normAlbum.includes(rAlbumClean)));

    const artistMatch =
      isVarious ||
      rArtist === normArtist ||
      rArtistNoThe === normArtistNoThe ||
      (normArtistNoThe.length >= 3 &&
        (rArtistNoThe.includes(normArtistNoThe) ||
          normArtistNoThe.includes(rArtistNoThe)));

    return albumMatch && artistMatch;
  });

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const score = (item) => {
      let s = 0;
      const cleanName = normalize(sanitize(item.collectionName || ""));
      const fullName = normalize(item.collectionName || "");
      const rawName = item.collectionName || "";
      const rArtist = normalize(item.artistName || "");

      if (cleanName === normAlbum || fullName === normAlbumFull) s -= 100;
      if (!isVarious && rArtist === normArtist) s -= 50;
      if (/super deluxe|deluxe|anniversary|expanded|bonus/i.test(rawName)) s += 25;
      if (/karaoke|tribute|cover|instrumental/i.test(rawName)) s += 60;
      if (item.trackCount === 1) s += 15;
      s += Math.abs(cleanName.length - normAlbum.length);
      return s;
    };
    return score(a) - score(b);
  });

  return candidates[0];
}

export async function fetchTracklist(artist, album) {
  const key = `${artist}|||${album}`;
  if (tracklistCache.has(key)) return tracklistCache.get(key);
  if (tracklistInFlight.has(key)) return tracklistInFlight.get(key);

  const promise = (async () => {
    const isVarious = /^various(\s+artists)?$/i.test((artist || "").trim());
    const cleanArtist = sanitize(artist);
    const cleanAlbum = sanitize(album);
    const term = isVarious ? cleanAlbum : `${cleanArtist} ${cleanAlbum}`;
    const searchUrl = buildSearchUrl(
      `term=${encodeURIComponent(term)}&media=music&entity=album&limit=15`,
    );

    const searchRes = await fetch(searchUrl);
    if (!searchRes.ok) throw new Error(`iTunes search ${searchRes.status}`);
    const searchData = await searchRes.json();

    let bestAlbum = pickBestAlbum(searchData.results, artist, album, isVarious);

    // Retry with album-only query if artist+album returned nothing (e.g. punctuation/stylized artist)
    if (!bestAlbum && !isVarious && cleanAlbum.length >= 3) {
      const fallbackUrl = buildSearchUrl(
        `term=${encodeURIComponent(cleanAlbum)}&media=music&entity=album&limit=15`,
      );
      const fallbackRes = await fetch(fallbackUrl);
      if (fallbackRes.ok) {
        const fallbackData = await fallbackRes.json();
        bestAlbum = pickBestAlbum(fallbackData.results, artist, album, false);
      }
    }

    if (!bestAlbum) {
      tracklistCache.set(key, null);
      return null;
    }

    const lookupUrl = buildLookupUrl(
      `id=${bestAlbum.collectionId}&entity=song`,
    );
    const lookupRes = await fetch(lookupUrl);
    if (!lookupRes.ok) throw new Error(`iTunes lookup ${lookupRes.status}`);
    const lookupData = await lookupRes.json();

    const tracks = (lookupData.results || [])
      .filter((r) => r.wrapperType === "track" && r.trackName)
      .sort((a, b) => {
        const discDiff = (a.discNumber || 1) - (b.discNumber || 1);
        if (discDiff !== 0) return discDiff;
        return (a.trackNumber || 0) - (b.trackNumber || 0);
      })
      .map((t, idx) => ({
        id: t.trackId || `${t.discNumber || 1}-${t.trackNumber || idx + 1}`,
        disc: t.discNumber || 1,
        number: t.trackNumber || idx + 1,
        name: t.trackName,
        duration: formatDuration(t.trackTimeMillis),
      }));

    if (tracks.length === 0) {
      tracklistCache.set(key, null);
      return null;
    }

    const discCount = new Set(tracks.map((t) => t.disc)).size;
    const result = {
      tracks,
      discCount,
      collectionName: bestAlbum.collectionName,
    };

    tracklistCache.set(key, result);
    return result;
  })();

  tracklistInFlight.set(key, promise);
  try {
    return await promise;
  } catch (err) {
    console.warn("iTunes tracklist error:", err);
    throw err;
  } finally {
    tracklistInFlight.delete(key);
  }
}
