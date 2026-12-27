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
  const archiveImages = Array.isArray(payload.images) ? payload.images : [];
  const wallpaperItems: BingWallpaperItem[] = [];

  for (const archiveImage of archiveImages) {
    const normalizedItem = buildWallpaperItem(market, archiveImage);
    if (!normalizedItem) {
      continue;
    }

    wallpaperItems.push(normalizedItem);
  }

  return wallpaperItems;
}

function buildWallpaperItem(market: string, archiveImage: BingArchiveImage): BingWallpaperItem | null {
  if (!archiveImage?.startdate) {
    return null;
  }

  const imageUrl = selectPreferredImageUrl(archiveImage);
  if (!imageUrl) {
    return null;
  }

  const fileName = extractBingFileName(imageUrl);
  if (!fileName) {
    return null;
  }

  const folderPath = buildMonthlyFolderPath(archiveImage.startdate);
  const baseName = stripFileExtension(fileName);

  return {
    market,
    startDate: archiveImage.startdate,
    fileName,
    baseName,
    folderPath,
    imagePath: `${folderPath}/${fileName}`,
    metadataPath: `${folderPath}/${baseName}.json`,
    imageUrl,
    metadata: archiveImage
  };
}

function selectPreferredImageUrl(archiveImage: BingArchiveImage): string {
  const candidateUrls = buildImageUrlCandidates(archiveImage);
  if (candidateUrls.length === 0) {
    return "";
  }

  for (const candidateUrl of candidateUrls) {
    if (hasJpegExtension(candidateUrl) && isUrlReachable(candidateUrl)) {
      return candidateUrl;
    }
  }

  return candidateUrls[0];
}

function buildImageUrlCandidates(archiveImage: BingArchiveImage): string[] {
  const candidateUrls: string[] = [];

  if (archiveImage.urlbase) {
    const normalizedBase = normalizeBingUrl(archiveImage.urlbase);
    candidateUrls.push(`${normalizedBase}_${DEFAULT_WALLPAPER_RESOLUTION}.jpg`);
  }

  if (!archiveImage.url) {
    return candidateUrls;
  }

  const resolvedUrl = normalizeBingUrl(archiveImage.url);
  if (!candidateUrls.includes(resolvedUrl)) {
    candidateUrls.push(resolvedUrl);
  }

  if (!hasWebpExtension(resolvedUrl)) {
    return candidateUrls;
  }

  const jpegFallbackUrl = resolvedUrl.replace(/\.webp(\?|$|&)/i, ".jpg$1");
  if (!candidateUrls.includes(jpegFallbackUrl)) {
    candidateUrls.unshift(jpegFallbackUrl);
  }

  return candidateUrls;
}

function hasJpegExtension(url: string): boolean {
  return /\.jpe?g(\?|$|&)/i.test(url);
}

function hasWebpExtension(url: string): boolean {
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

  const extensionMatch = rawName.match(/\.(jpe?g|webp)$/i);
  if (!rawName || !extensionMatch || extensionMatch.index === undefined) {
    return "";
  }

  const normalizedExtension = extensionMatch[1].toLowerCase();
  const fileExtension = normalizedExtension === "jpeg" ? "jpg" : normalizedExtension;
  const stem = rawName.slice(0, extensionMatch.index);

  return `${stem}.${fileExtension}`;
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
