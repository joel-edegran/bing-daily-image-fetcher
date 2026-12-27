export interface BingWallpaperItem {
  market: string;
  startDate: string;
  fileName: string;
  baseName: string;
  folderPath: string;
  imagePath: string;
  metadataPath: string;
  imageUrl: string;
  metadata: Record<string, unknown>;
}

interface BingArchiveImage {
  startdate?: string;
  url?: string;
  urlbase?: string;
  [key: string]: unknown;
}

interface BingArchiveResponse {
  images?: BingArchiveImage[];
}

/**
 * Fetches wallpaper entries for a given Bing market from HPImageArchive.aspx.
 */
export function fetchBingWallpapers(market: string): BingWallpaperItem[] {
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

  const payload = JSON.parse(response.getContentText()) as BingArchiveResponse;
  const images = Array.isArray(payload.images) ? payload.images : [];
  const items: BingWallpaperItem[] = [];

  for (const image of images) {
    const normalized = buildWallpaperItem(market, image);
    if (normalized) {
      items.push(normalized);
    }
  }

  return items;
}

function buildWallpaperItem(market: string, image: BingArchiveImage): BingWallpaperItem | null {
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
    market,
    startDate: image.startdate,
    fileName,
    baseName,
    folderPath,
    imagePath: `${folderPath}/${fileName}`,
    metadataPath: `${folderPath}/${baseName}.json`,
    imageUrl,
    metadata: image
  };
}

function selectPreferredImageUrl(image: BingArchiveImage): string {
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

function buildImageUrlCandidates(image: BingArchiveImage): string[] {
  const candidates: string[] = [];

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

function isUrlReachable(url: string): boolean {
  if (!url) {
    return false;
  }

  const response = UrlFetchApp.fetch(url, {
    method: "get",
    muteHttpExceptions: true
  });

  return response.getResponseCode() === 200;
}

function normalizeBingUrl(rawUrl: string): string {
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

function extractBingFileName(imageUrl: string): string {
  const idMatch = imageUrl.match(/[?&]id=([^&]+)/i);
  const rawName = idMatch
    ? decodeURIComponent(idMatch[1])
    : (imageUrl.split("/").pop() || "").split("?")[0];

  const extMatch = rawName.match(/\.(jpe?g|webp)$/i);
  if (!rawName || !extMatch || extMatch.index === undefined) {
    return "";
  }

  const ext = extMatch[1].toLowerCase() === "jpeg" ? "jpg" : extMatch[1].toLowerCase();
  const stem = rawName.slice(0, extMatch.index);

  return `${stem}.${ext}`;
}

function buildMonthlyFolderPath(startDate: string): string {
  const match = String(startDate).match(/^(\d{4})(\d{2})\d{2}$/);
  if (!match) {
    return "/BingWallpapers/unknown";
  }

  return `/BingWallpapers/${match[1]}/${match[2]}`;
}

function stripFileExtension(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, "");
}
