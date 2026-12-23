const BING_MARKETS = [
  "sv-SE",
  "en-US",
  "de-DE",
  "fr-FR",
  "ja-JP",
  "pt-BR",
  "en-IN",
  "zh-CN"
] as const;

const DEFAULT_DROPBOX_BASE_FOLDER = "/BingWallpapers";

export interface SyncSummary {
  marketsProcessed: number;
  itemsEvaluated: number;
  imagesUploaded: number;
  metadataUploaded: number;
  skipped: number;
  errors: number;
}

interface WallpaperItem {
  market?: string;
  fileName?: string;
  imageUrl?: string;
  imagePath?: string;
  metadataPath?: string;
  baseName?: string;
  startDate?: string;
  [key: string]: unknown;
}

interface EnrichedWallpaperItem extends WallpaperItem {
  imageId: string;
  isoWeek: string;
  baseName: string;
  fileName: string;
  metadataFileName: string;
  folderPath: string;
  imagePath: string;
  metadataPath: string;
}

interface ProcessResult {
  imagesUploaded: number;
  metadataUploaded: number;
  skipped: boolean;
}

interface DropboxListEntry {
  [".tag"]?: string;
  name?: string;
}

interface DropboxListResponse {
  entries?: DropboxListEntry[];
  has_more?: boolean;
  cursor?: string;
}

declare function getDropboxAccessToken(): string;
declare function fetchBingWallpapers(market: string): WallpaperItem[];
declare function downloadImageBytes(
  imageUrl: string | undefined
): GoogleAppsScript.Base.Blob | string | number[] | GoogleAppsScript.Byte[];
declare function uploadBytesToDropbox(
  path: string,
  payload: unknown,
  accessToken: string
): void;
declare function buildMetadataJsonPayload(item: EnrichedWallpaperItem): string;

/**
 * Entry point for scheduled or manual execution. Collects unique Bing
 * wallpapers across markets (first occurrence wins), indexes target Dropbox
 * folders once, and uploads missing images and/or JSON metadata files.
 */
export function runBingWallpaperSync(): SyncSummary {
  const accessToken = getDropboxAccessToken();
  const baseFolder = getDropboxBaseFolder();
  const candidatesByMotif = new Map<string, EnrichedWallpaperItem>();

  const summary: SyncSummary = {
    marketsProcessed: 0,
    itemsEvaluated: 0,
    imagesUploaded: 0,
    metadataUploaded: 0,
    skipped: 0,
    errors: 0
  };

  for (const market of BING_MARKETS) {
    summary.marketsProcessed += 1;

    let wallpapers: WallpaperItem[] = [];
    try {
      wallpapers = fetchBingWallpapers(market);
    } catch (error) {
      summary.errors += 1;
      console.error(`Failed to fetch wallpapers for market "${market}": ${getErrorMessage(error)}`);
      continue;
    }

    for (const item of wallpapers) {
      summary.itemsEvaluated += 1;

      try {
        const enrichedItem = enrichWallpaperIdentity(item, baseFolder);
        const dedupKey = enrichedItem.imageId;

        if (candidatesByMotif.has(dedupKey)) {
          summary.skipped += 1;
          console.log(
            `Skipped duplicate motif "${enrichedItem.imageId}" (${market}): ${enrichedItem.fileName}`
          );
          continue;
        }

        candidatesByMotif.set(dedupKey, enrichedItem);
      } catch (error) {
        summary.errors += 1;
        console.error(
          `Failed normalizing item "${item.fileName || item.imageUrl}" (${market}): ${getErrorMessage(error)}`
        );
      }
    }
  }

  const folderSnapshots = new Map<string, Set<string> | null>();
  for (const item of candidatesByMotif.values()) {
    if (folderSnapshots.has(item.folderPath)) {
      continue;
    }

    try {
      const fileNames = listDropboxFolderFileNames(item.folderPath, accessToken);
      folderSnapshots.set(item.folderPath, new Set(fileNames));
    } catch (error) {
      summary.errors += 1;
      folderSnapshots.set(item.folderPath, null);
      console.error(
        `Failed to list Dropbox folder "${item.folderPath}": ${getErrorMessage(error)}`
      );
    }
  }

  for (const item of candidatesByMotif.values()) {
    const existingFiles = folderSnapshots.get(item.folderPath);
    if (!existingFiles) {
      continue;
    }

    try {
      const result = processWallpaperItemWithSnapshot(item, existingFiles, accessToken);
      summary.imagesUploaded += result.imagesUploaded;
      summary.metadataUploaded += result.metadataUploaded;
      if (result.skipped) {
        summary.skipped += 1;
        console.log(`Skipped existing files on Dropbox (${item.market}): ${item.imagePath}`);
      }
    } catch (error) {
      summary.errors += 1;
      console.error(
        `Failed processing item "${item.fileName}" (${item.market}): ${getErrorMessage(error)}`
      );
    }
  }

  console.log(`Bing wallpaper sync completed: ${JSON.stringify(summary)}`);
  return summary;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function getDropboxBaseFolder(): string {
  const rawValue = PropertiesService.getScriptProperties().getProperty("DROPBOX_BASE_FOLDER");
  const trimmed = String(rawValue || "").trim();
  const candidate = trimmed || DEFAULT_DROPBOX_BASE_FOLDER;
  const withLeadingSlash = candidate.startsWith("/") ? candidate : `/${candidate}`;
  return withLeadingSlash.replace(/\/+$/, "") || DEFAULT_DROPBOX_BASE_FOLDER;
}

function listDropboxFolderFileNames(folderPath: string, accessToken: string): string[] {
  const fileNames: string[] = [];
  let response = UrlFetchApp.fetch("https://api.dropboxapi.com/2/files/list_folder", {
    method: "post",
    contentType: "application/json",
    headers: {
      Authorization: `Bearer ${accessToken}`
    },
    payload: JSON.stringify({
      path: folderPath,
      recursive: false
    }),
    muteHttpExceptions: true
  });

  let statusCode = response.getResponseCode();
  let responseText = response.getContentText();

  if (statusCode === 409 && responseText.includes("path/not_found")) {
    return fileNames;
  }

  if (statusCode !== 200) {
    throw new Error(
      `Dropbox list_folder failed for "${folderPath}" with HTTP ${statusCode}: ${responseText}`
    );
  }

  let data = JSON.parse(responseText) as DropboxListResponse;
  collectFileNamesFromEntries(data.entries, fileNames);

  while (data.has_more && data.cursor) {
    response = UrlFetchApp.fetch("https://api.dropboxapi.com/2/files/list_folder/continue", {
      method: "post",
      contentType: "application/json",
      headers: {
        Authorization: `Bearer ${accessToken}`
      },
      payload: JSON.stringify({
        cursor: data.cursor
      }),
      muteHttpExceptions: true
    });

    statusCode = response.getResponseCode();
    responseText = response.getContentText();

    if (statusCode !== 200) {
      throw new Error(
        `Dropbox list_folder/continue failed for "${folderPath}" with HTTP ${statusCode}: ${responseText}`
      );
    }

    data = JSON.parse(responseText) as DropboxListResponse;
    collectFileNamesFromEntries(data.entries, fileNames);
  }

  return fileNames;
}

function collectFileNamesFromEntries(
  entries: DropboxListEntry[] | undefined,
  targetNames: string[]
): void {
  if (!Array.isArray(entries)) {
    return;
  }

  for (const entry of entries) {
    if (entry && entry[".tag"] === "file" && entry.name) {
      targetNames.push(entry.name);
    }
  }
}

function enrichWallpaperIdentity(
  wallpaperItem: WallpaperItem,
  baseFolder: string
): EnrichedWallpaperItem {
  const cleanBase = String(baseFolder || DEFAULT_DROPBOX_BASE_FOLDER).replace(/\/+$/, "");
  const sourceText = String(
    wallpaperItem.fileName || wallpaperItem.imageUrl || wallpaperItem.imagePath || ""
  );
  const yearMonthPath = extractYearMonthPath(wallpaperItem);
  const folderPath = `${cleanBase}/${yearMonthPath}`;
  const isoWeek = computeIsoWeek(wallpaperItem.startDate);
  const imageId = extractImageId(sourceText, wallpaperItem.baseName);
  const baseName = resolveBaseName(wallpaperItem, sourceText, imageId);
  const extension = resolveImageExtension(sourceText);
  const fileName = `${baseName}${extension}`;
  const metadataFileName = `${baseName}.json`;

  return {
    ...wallpaperItem,
    imageId,
    isoWeek,
    baseName,
    fileName,
    metadataFileName,
    folderPath,
    imagePath: `${folderPath}/${fileName}`,
    metadataPath: `${folderPath}/${metadataFileName}`
  };
}

function extractImageId(sourceText: string, fallbackBaseName?: string): string {
  const cleanName = sourceText.split("?")[0].split("/").pop() || "";
  const ohrMatch = cleanName.match(/^OHR\.([^_]+)/i);
  if (ohrMatch && ohrMatch[1]) {
    return ohrMatch[1].toLowerCase();
  }

  const anyLongDigits = cleanName.match(/(\d{8,})/);
  if (anyLongDigits && anyLongDigits[1]) {
    return anyLongDigits[1];
  }

  const motifSource =
    fallbackBaseName || cleanName.replace(/\.(jpg|jpeg|webp|png|json)$/i, "");
  return motifSource.replace(/[_-](?:1920x1080|UHD|uhd).*$/i, "").toLowerCase();
}

function computeIsoWeek(startDateStr?: string): string {
  let dateObj: Date;
  const raw = String(startDateStr || "");
  if (/^\d{8}$/.test(raw)) {
    const year = Number(raw.slice(0, 4));
    const month = Number(raw.slice(4, 6)) - 1;
    const day = Number(raw.slice(6, 8));
    dateObj = new Date(Date.UTC(year, month, day));
  } else {
    const now = new Date();
    dateObj = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  }

  const dayNum = dateObj.getUTCDay() || 7;
  dateObj.setUTCDate(dateObj.getUTCDate() + 4 - dayNum);
  const weekYear = dateObj.getUTCFullYear();
  const yearStart = new Date(Date.UTC(weekYear, 0, 1));
  const weekNo = Math.ceil(((dateObj.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);

  return `${weekYear}-W${String(weekNo).padStart(2, "0")}`;
}

function extractYearMonthPath(wallpaperItem: WallpaperItem): string {
  const sourcePath = wallpaperItem.imagePath || wallpaperItem.metadataPath || "";
  const match = sourcePath.match(/\/(\d{4})\/(\d{2})\//);
  if (match) {
    return `${match[1]}/${match[2]}`;
  }

  const dateStr = String(wallpaperItem.startDate || "");
  if (/^\d{8}$/.test(dateStr)) {
    return `${dateStr.slice(0, 4)}/${dateStr.slice(4, 6)}`;
  }

  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}/${month}`;
}

function resolveBaseName(
  wallpaperItem: WallpaperItem,
  sourceText: string,
  imageId: string
): string {
  if (wallpaperItem.baseName) {
    return String(wallpaperItem.baseName);
  }
  const lastSegment = sourceText.split("?")[0].split("/").pop() || "";
  const stripped = lastSegment.replace(/\.(jpg|jpeg|webp|png|json)$/i, "");
  return stripped || imageId;
}

function resolveImageExtension(sourceText: string): string {
  const cleanText = sourceText.split("?")[0];
  const extMatch = cleanText.match(/\.(jpg|jpeg|webp)$/i);
  if (extMatch) {
    const normalized = extMatch[1].toLowerCase();
    return normalized === "jpeg" ? ".jpg" : `.${normalized}`;
  }
  return ".jpg";
}

function processWallpaperItemWithSnapshot(
  wallpaperItem: EnrichedWallpaperItem,
  existingFiles: Set<string>,
  accessToken: string
): ProcessResult {
  const metadataFileName = wallpaperItem.metadataFileName || `${wallpaperItem.baseName}.json`;
  const imageExists = existingFiles.has(wallpaperItem.fileName);
  const metadataExists = existingFiles.has(metadataFileName);

  if (imageExists && metadataExists) {
    return {
      imagesUploaded: 0,
      metadataUploaded: 0,
      skipped: true
    };
  }

  let imagesUploaded = 0;
  let metadataUploaded = 0;

  if (!imageExists) {
    const imageBytes = downloadImageBytes(wallpaperItem.imageUrl);
    uploadBytesToDropbox(wallpaperItem.imagePath, imageBytes, accessToken);
    existingFiles.add(wallpaperItem.fileName);
    imagesUploaded = 1;
    console.log(`Uploaded image: ${wallpaperItem.imagePath} (${wallpaperItem.market})`);
  }

  if (!metadataExists) {
    const jsonPayload = buildMetadataJsonPayload(wallpaperItem);
    uploadBytesToDropbox(wallpaperItem.metadataPath, jsonPayload, accessToken);
    existingFiles.add(metadataFileName);
    metadataUploaded = 1;
    console.log(`Uploaded metadata: ${wallpaperItem.metadataPath} (${wallpaperItem.market})`);
  }

  return {
    imagesUploaded,
    metadataUploaded,
    skipped: false
  };
}
