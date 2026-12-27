const HTTP_OK = 200;
const BING_ARCHIVE_BASE_URL = "https://www.bing.com/HPImageArchive.aspx";
const BING_ARCHIVE_ENTRY_COUNT = 8;
const DEFAULT_WALLPAPER_RESOLUTION = "1920x1080";
const DEFAULT_BASE_FOLDER = "/BingWallpapers";
const UNKNOWN_FOLDER_PATH = `${DEFAULT_BASE_FOLDER}/unknown`;
const MILLISECONDS_PER_DAY = 86400000;
const DAYS_PER_ISO_WEEK = 7;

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

export interface NormalizedWallpaperPaths {
  baseFolder: string;
  yearMonthPath: string;
  folderPath: string;
  baseName: string;
  fileName: string;
  metadataFileName: string;
  imagePath: string;
  metadataPath: string;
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

/**
 * Normalizes folder, image, and JSON metadata paths for a wallpaper entry.
 */
export function normalizeWallpaperPaths(params: {
  baseFolder?: string;
  startDate?: string;
  fileName?: string;
  baseName?: string;
  imageUrl?: string;
  imagePath?: string;
  metadataPath?: string;
}): NormalizedWallpaperPaths {
  const cleanBaseFolder = sanitizeBaseFolder(params.baseFolder);
  const sourceText = String(params.fileName || params.imageUrl || params.imagePath || "");
  const yearMonthPath = extractYearMonthPath(params);
  const folderPath = `${cleanBaseFolder}/${yearMonthPath}`;
  const motifId = extractWallpaperMotifId(sourceText, params.baseName);
  const baseName = resolveBaseName(params.baseName, sourceText, motifId);
  const fileExtension = resolveImageExtension(sourceText);
  const fileName = `${baseName}${fileExtension}`;
  const metadataFileName = `${baseName}.json`;

  return {
    baseFolder: cleanBaseFolder,
    yearMonthPath,
    folderPath,
    baseName,
    fileName,
    metadataFileName,
    imagePath: `${folderPath}/${fileName}`,
    metadataPath: `${folderPath}/${metadataFileName}`
  };
}

/**
 * Extracts a normalized motif identifier used to deduplicate wallpapers across markets.
 */
export function extractWallpaperMotifId(sourceText: string, fallbackBaseName?: string): string {
  const cleanName = stripQueryAndDirectory(sourceText);
  const ohrMatch = cleanName.match(/^OHR\.([^_]+)/i);
  if (ohrMatch?.[1]) {
    return ohrMatch[1].toLowerCase();
  }

  const longDigitsMatch = cleanName.match(/(\d{8,})/);
  if (longDigitsMatch?.[1]) {
    return longDigitsMatch[1];
  }

  const motifSource = fallbackBaseName || stripKnownMediaExtension(cleanName);
  return motifSource.replace(/[_-](?:1920x1080|UHD|uhd).*$/i, "").toLowerCase();
}

/**
 * Computes the ISO 8601 week string (YYYY-Www) for an YYYYMMDD date or current UTC date.
 */
export function computeIsoWeek(startDateStr?: string): string {
  const rawDate = String(startDateStr ?? "");
  const dateObject = parseCompactUtcDate(rawDate) ?? getCurrentUtcDate();

  const dayNumber = dateObject.getUTCDay() || DAYS_PER_ISO_WEEK;
  dateObject.setUTCDate(dateObject.getUTCDate() + 4 - dayNumber);
  const weekYear = dateObject.getUTCFullYear();
  const yearStart = new Date(Date.UTC(weekYear, 0, 1));
  const weekNumber = Math.ceil(
    ((dateObject.getTime() - yearStart.getTime()) / MILLISECONDS_PER_DAY + 1) /
      DAYS_PER_ISO_WEEK
  );

  return `${weekYear}-W${String(weekNumber).padStart(2, "0")}`;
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

  const paths = normalizeWallpaperPaths({
    baseFolder: DEFAULT_BASE_FOLDER,
    startDate: archiveImage.startdate,
    fileName,
    imageUrl
  });

  return {
    market,
    startDate: archiveImage.startdate,
    fileName: paths.fileName,
    baseName: paths.baseName,
    folderPath: paths.folderPath,
    imagePath: paths.imagePath,
    metadataPath: paths.metadataPath,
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
  const rawName = idMatch ? decodeURIComponent(idMatch[1]) : stripQueryAndDirectory(imageUrl);

  const extensionMatch = rawName.match(/\.(jpe?g|webp)$/i);
  if (!rawName || !extensionMatch || extensionMatch.index === undefined) {
    return "";
  }

  const normalizedExtension = extensionMatch[1].toLowerCase();
  const fileExtension = normalizedExtension === "jpeg" ? "jpg" : normalizedExtension;
  const stem = rawName.slice(0, extensionMatch.index);

  return `${stem}.${fileExtension}`;
}

function sanitizeBaseFolder(baseFolder?: string): string {
  const trimmedValue = String(baseFolder ?? "").trim();
  const candidatePath = trimmedValue || DEFAULT_BASE_FOLDER;
  const normalizedPath = candidatePath.startsWith("/") ? candidatePath : `/${candidatePath}`;
  return normalizedPath.replace(/\/+$/, "") || DEFAULT_BASE_FOLDER;
}

function extractYearMonthPath(params: {
  startDate?: string;
  imagePath?: string;
  metadataPath?: string;
}): string {
  const sourcePath = params.imagePath || params.metadataPath || "";
  const pathMatch = sourcePath.match(/\/(\d{4})\/(\d{2})\//);
  if (pathMatch) {
    return `${pathMatch[1]}/${pathMatch[2]}`;
  }

  const dateText = String(params.startDate ?? "");
  const match = dateText.match(/^(\d{4})(\d{2})\d{2}$/);
  if (match) {
    return `${match[1]}/${match[2]}`;
  }

  const now = getCurrentUtcDate();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const fallback = `${year}/${month}`;
  return fallback || UNKNOWN_FOLDER_PATH;
}

function resolveBaseName(baseName: string | undefined, sourceText: string, motifId: string): string {
  if (baseName) {
    return String(baseName);
  }

  const strippedName = stripKnownMediaExtension(stripQueryAndDirectory(sourceText));
  return strippedName || motifId;
}

function resolveImageExtension(sourceText: string): string {
  const cleanText = sourceText.split("?")[0];
  const extensionMatch = cleanText.match(/\.(jpg|jpeg|webp)$/i);
  if (!extensionMatch) {
    return ".jpg";
  }

  const normalized = extensionMatch[1].toLowerCase();
  return normalized === "jpeg" ? ".jpg" : `.${normalized}`;
}

function stripQueryAndDirectory(value: string): string {
  return value.split("?")[0].split("/").pop() ?? "";
}

function stripKnownMediaExtension(fileName: string): string {
  return fileName.replace(/\.(jpg|jpeg|webp|png|json)$/i, "");
}

function parseCompactUtcDate(rawDate: string): Date | null {
  if (!/^\d{8}$/.test(rawDate)) {
    return null;
  }

  const year = Number(rawDate.slice(0, 4));
  const month = Number(rawDate.slice(4, 6)) - 1;
  const day = Number(rawDate.slice(6, 8));
  return new Date(Date.UTC(year, month, day));
}

function getCurrentUtcDate(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
