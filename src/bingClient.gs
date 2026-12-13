/**
 * Fetches wallpaper entries for a given Bing market from HPImageArchive.aspx.
 *
 * @param {string} market Market locale code (for example, "sv-SE" or "en-US").
 * @return {Array<Object>}
 */
function fetchBingWallpapers(market) {
  if (!market) {
    return [];
  }

  const archiveUrl =
    "https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=" +
    encodeURIComponent(market);

  const response = UrlFetchApp.fetch(archiveUrl, {
    muteHttpExceptions: true
  });

  if (response.getResponseCode() !== 200) {
    return [];
  }

  const payload = JSON.parse(response.getContentText());
  const images = Array.isArray(payload.images) ? payload.images : [];
  const items = [];

  for (const image of images) {
    const normalized = buildWallpaperItem(market, image);
    if (normalized) {
      items.push(normalized);
    }
  }

  return items;
}

/**
 * Normalizes a raw Bing image entry into a structured wallpaper item,
 * preferring .jpg over .webp when available.
 *
 * @param {string} market
 * @param {Object} image
 * @return {Object|null}
 */
function buildWallpaperItem(market, image) {
  if (!image || !image.startdate) {
    return null;
  }

  const imageUrl = selectPreferredImageUrl(image);
  if (!imageUrl) {
    return null;
  }

  const fileName = extractBingFileName(imageUrl);
  if (!fileName) {
    return null;
  }

  const folderPath = buildMonthlyFolderPath(image.startdate);
  const baseName = stripFileExtension(fileName);

  return {
    market: market,
    startDate: image.startdate,
    fileName: fileName,
    baseName: baseName,
    folderPath: folderPath,
    imagePath: `${folderPath}/${fileName}`,
    metadataPath: `${folderPath}/${baseName}.json`,
    imageUrl: imageUrl,
    metadata: image
  };
}

/**
 * Selects the preferred image URL, prioritizing .jpg over .webp.
 *
 * @param {Object} image
 * @return {string}
 */
function selectPreferredImageUrl(image) {
  const candidates = buildImageUrlCandidates(image);
  if (candidates.length === 0) {
    return "";
  }

  for (const candidateUrl of candidates) {
    if (/\.jpe?g(\?|$|&)/i.test(candidateUrl) && isUrlReachable(candidateUrl)) {
      return candidateUrl;
    }
  }

  return candidates[0];
}

/**
 * Builds candidate image URLs ordered with .jpg before .webp.
 *
 * @param {Object} image
 * @return {Array<string>}
 */
function buildImageUrlCandidates(image) {
  const candidates = [];

  if (image.urlbase) {
    const base = normalizeBingUrl(image.urlbase);
    candidates.push(`${base}_1920x1080.jpg`);
  }

  if (image.url) {
    const resolvedUrl = normalizeBingUrl(image.url);
    if (!candidates.includes(resolvedUrl)) {
      candidates.push(resolvedUrl);
    }

    if (/\.webp(\?|$|&)/i.test(resolvedUrl)) {
      const jpgFallback = resolvedUrl.replace(/\.webp(\?|$|&)/i, ".jpg$1");
      if (!candidates.includes(jpgFallback)) {
        candidates.unshift(jpgFallback);
      }
    }
  }

  return candidates;
}

/**
 * Checks whether a candidate image URL responds with HTTP 200.
 *
 * @param {string} url
 * @return {boolean}
 */
function isUrlReachable(url) {
  if (!url) {
    return false;
  }

  const response = UrlFetchApp.fetch(url, {
    method: "get",
    muteHttpExceptions: true
  });

  return response.getResponseCode() === 200;
}

/**
 * Ensures a Bing relative or protocol-relative path has a full HTTPS origin.
 *
 * @param {string} rawUrl
 * @return {string}
 */
function normalizeBingUrl(rawUrl) {
  if (!rawUrl) {
    return "";
  }

  if (rawUrl.startsWith("https://") || rawUrl.startsWith("http://")) {
    return rawUrl;
  }

  if (rawUrl.startsWith("//")) {
    return `https:${rawUrl}`;
  }

  return `https://www.bing.com${rawUrl.startsWith("/") ? "" : "/"}${rawUrl}`;
}

/**
 * Extracts a normalized filename with extension from a Bing image URL.
 *
 * @param {string} imageUrl
 * @return {string}
 */
function extractBingFileName(imageUrl) {
  const idMatch = imageUrl.match(/[?&]id=([^&]+)/i);
  const rawName = idMatch
    ? decodeURIComponent(idMatch[1])
    : imageUrl.split("/").pop().split("?")[0];

  const extMatch = rawName.match(/\.(jpe?g|webp)$/i);
  if (!rawName || !extMatch) {
    return "";
  }

  const ext = extMatch[1].toLowerCase() === "jpeg"
    ? "jpg"
    : extMatch[1].toLowerCase();
  const stem = rawName.slice(0, extMatch.index);

  return `${stem}.${ext}`;
}

/**
 * Builds the Dropbox folder path (/BingWallpapers/YYYY/MM) from YYYYMMDD.
 *
 * @param {string} startDate
 * @return {string}
 */
function buildMonthlyFolderPath(startDate) {
  const match = String(startDate).match(/^(\d{4})(\d{2})\d{2}$/);
  if (!match) {
    return "/BingWallpapers/unknown";
  }

  return `/BingWallpapers/${match[1]}/${match[2]}`;
}

/**
 * Removes the trailing file extension from a filename.
 *
 * @param {string} fileName
 * @return {string}
 */
function stripFileExtension(fileName) {
  return fileName.replace(/\.[^.]+$/, "");
}