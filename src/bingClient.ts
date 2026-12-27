const HTTP_OK = 200;
const BING_ARCHIVE_BASE_URL = "https://www.bing.com/HPImageArchive.aspx";
const BING_ARCHIVE_ENTRY_COUNT = 8;
const DEFAULT_WALLPAPER_RESOLUTION = "1920x1080";
const UNKNOWN_FOLDER_PATH = "/BingWallpapers/unknown";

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
    `${BING_ARCHIVE_BASE_URL}?format=js&idx=0&n=${BING_ARCHIVE_ENTRY_COUNT}&mkt=` +
    encodeURIComponent(market);

  const response = UrlFetchApp.fetch(archiveUrl, {
    muteHttpExceptions: true
  });

  if (response.getResponseCode() !== HTTP_OK) {
    return [];
  }

  const payload = JSON.parse(response.getContentText()) as BingArchiveResponse;
  const images = Array.isArray(payload.images) ? payload.images : [];
  const items: BingWallpaperItem[] = [];

  for (const image of images) {
    const normalized = buildWallpaperItem(market, image);
    if (!normalized) {
      continue;
    }

    items.push(normalized);
  }

  return items;
}

function buildWallpaperItem(market: string, image: BingArchiveImage): BingWallpaperItem | null {
  if (!image?.startdate) {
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
    if (isJpegUrl(candidateUrl) && isUrlReachable(candidateUrl)) {
      return candidateUrl;
    }
  }

  return candidates[0];
}

function buildImageUrlCandidates(image: BingArchiveImage): string[] {
  const candidates: string[] = [];

  if (image.urlbase) {
    const base = normalizeBingUrl(image.urlbase);
    candidates.push(`${base}_${DEFAULT_WALLPAPER_RESOLUTION}.jpg`);
  }

  if (!image.url) {
    return candidates;
  }

  const resolvedUrl = normalizeBingUrl(image.url);
  if (!candidates.includes(resolvedUrl)) {
    candidates.push(resolvedUrl);
  }

  if (!isWebpUrl(resolvedUrl)) {
    return candidates;
  }

  const jpgFallback = resolvedUrl.replace(/\.webp(\?|$|&)/i, ".jpg$1");
  if (!candidates.includes(jpgFallback)) {
    candidates.unshift(jpgFallback);
  }

  return candidates;
}

function isJpegUrl(url: string): boolean {
  return /\.jpe?g(\?|$|&)/i.test(url);
}

function isWebpUrl(url: string): boolean {
  return /\.webp(\?|$|&)/i.test(url);
}

function isUrlReachable(url: string): boolean {
  if (!url) {
    return false;
  }

  const response = UrlFetchApp.fetch(url, {
    method: "get",
    muteHttpExceptions: true
  });

  return response.getResponseCode() === HTTP_OK;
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

  const leadingSlash = rawUrl.startsWith("/") ? "" : "/";
  return `https://www.bing.com${leadingSlash}${rawUrl}`;
}

function extractBingFileName(imageUrl: string): string {
  const idMatch = imageUrl.match(/[?&]id=([^&]+)/i);
  const rawName = idMatch
    ? decodeURIComponent(idMatch[1])
    : (imageUrl.split("/").pop() ?? "").split("?")[0];

  const extMatch = rawName.match(/\.(jpe?g|webp)$/i);
  if (!rawName || !extMatch || extMatch.index === undefined) {
    return "";
  }

  const rawExt = extMatch[1].toLowerCase();
  const ext = rawExt === "jpeg" ? "jpg" : rawExt;
  const stem = rawName.slice(0, extMatch.index);

  return `${stem}.${ext}`;
}

function buildMonthlyFolderPath(startDate: string): string {
  const match = String(startDate).match(/^(\d{4})(\d{2})\d{2}$/);
  if (!match) {
    return UNKNOWN_FOLDER_PATH;
  }

  return `/BingWallpapers/${match[1]}/${match[2]}`;
}

function stripFileExtension(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, "");
}
