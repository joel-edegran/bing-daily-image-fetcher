import { type BingWallpaperItem, fetchBingWallpapers } from "./bingClient";
import { inspectSnapshotPresence } from "./deduplication";
import {
  buildMetadataJsonPayload,
  downloadImageBytes,
  getDropboxAccessToken,
  listDropboxFolderFileNames,
  uploadBytesToDropbox
} from "./dropboxClient";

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
const MILLISECONDS_PER_DAY = 86400000;
const DAYS_PER_ISO_WEEK = 7;

export interface SyncSummary {
  marketsProcessed: number;
  itemsEvaluated: number;
  imagesUploaded: number;
  metadataUploaded: number;
  skipped: number;
  errors: number;
}

interface EnrichedWallpaperItem extends BingWallpaperItem {
  imageId: string;
  isoWeek: string;
  metadataFileName: string;
}

interface ProcessResult {
  imagesUploaded: number;
  metadataUploaded: number;
  skipped: boolean;
}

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

    let wallpapers: BingWallpaperItem[] = [];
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
        const deduplicationKey = enrichedItem.imageId;

        if (candidatesByMotif.has(deduplicationKey)) {
          summary.skipped += 1;
          console.log(
            `Skipped duplicate motif "${enrichedItem.imageId}" (${market}): ${enrichedItem.fileName}`
          );
          continue;
        }

        candidatesByMotif.set(deduplicationKey, enrichedItem);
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
  const trimmedValue = String(rawValue ?? "").trim();
  const candidatePath = trimmedValue || DEFAULT_DROPBOX_BASE_FOLDER;
  const normalizedPath = candidatePath.startsWith("/") ? candidatePath : `/${candidatePath}`;
  return normalizedPath.replace(/\/+$/, "") || DEFAULT_DROPBOX_BASE_FOLDER;
}

function enrichWallpaperIdentity(
  wallpaperItem: BingWallpaperItem,
  baseFolder: string
): EnrichedWallpaperItem {
  const cleanBaseFolder = String(baseFolder || DEFAULT_DROPBOX_BASE_FOLDER).replace(/\/+$/, "");
  const sourceText = String(
    wallpaperItem.fileName || wallpaperItem.imageUrl || wallpaperItem.imagePath || ""
  );
  const yearMonthPath = extractYearMonthPath(wallpaperItem);
  const folderPath = `${cleanBaseFolder}/${yearMonthPath}`;
  const isoWeek = computeIsoWeek(wallpaperItem.startDate);
  const imageId = extractImageId(sourceText, wallpaperItem.baseName);
  const baseName = resolveBaseName(wallpaperItem, sourceText, imageId);
  const fileExtension = resolveImageExtension(sourceText);
  const fileName = `${baseName}${fileExtension}`;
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
  const cleanName = sourceText.split("?")[0].split("/").pop() ?? "";
  const ohrMatch = cleanName.match(/^OHR\.([^_]+)/i);
  if (ohrMatch?.[1]) {
    return ohrMatch[1].toLowerCase();
  }

  const longDigitsMatch = cleanName.match(/(\d{8,})/);
  if (longDigitsMatch?.[1]) {
    return longDigitsMatch[1];
  }

  const motifSource =
    fallbackBaseName || cleanName.replace(/\.(jpg|jpeg|webp|png|json)$/i, "");
  return motifSource.replace(/[_-](?:1920x1080|UHD|uhd).*$/i, "").toLowerCase();
}

function computeIsoWeek(startDateStr?: string): string {
  let dateObject: Date;
  const rawDate = String(startDateStr ?? "");
  if (/^\d{8}$/.test(rawDate)) {
    const year = Number(rawDate.slice(0, 4));
    const month = Number(rawDate.slice(4, 6)) - 1;
    const day = Number(rawDate.slice(6, 8));
    dateObject = new Date(Date.UTC(year, month, day));
  } else {
    const now = new Date();
    dateObject = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  }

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

function extractYearMonthPath(wallpaperItem: BingWallpaperItem): string {
  const sourcePath = wallpaperItem.imagePath || wallpaperItem.metadataPath || "";
  const pathMatch = sourcePath.match(/\/(\d{4})\/(\d{2})\//);
  if (pathMatch) {
    return `${pathMatch[1]}/${pathMatch[2]}`;
  }

  const dateText = String(wallpaperItem.startDate ?? "");
  if (/^\d{8}$/.test(dateText)) {
    return `${dateText.slice(0, 4)}/${dateText.slice(4, 6)}`;
  }

  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}/${month}`;
}

function resolveBaseName(
  wallpaperItem: BingWallpaperItem,
  sourceText: string,
  imageId: string
): string {
  if (wallpaperItem.baseName) {
    return String(wallpaperItem.baseName);
  }
  const lastSegment = sourceText.split("?")[0].split("/").pop() ?? "";
  const strippedName = lastSegment.replace(/\.(jpg|jpeg|webp|png|json)$/i, "");
  return strippedName || imageId;
}

function resolveImageExtension(sourceText: string): string {
  const cleanText = sourceText.split("?")[0];
  const extensionMatch = cleanText.match(/\.(jpg|jpeg|webp)$/i);
  if (extensionMatch) {
    const normalized = extensionMatch[1].toLowerCase();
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
  const presence = inspectSnapshotPresence(existingFiles, wallpaperItem.fileName, metadataFileName);

  if (presence.allExist) {
    return {
      imagesUploaded: 0,
      metadataUploaded: 0,
      skipped: true
    };
  }

  let imagesUploaded = 0;
  let metadataUploaded = 0;

  if (!presence.imageExists) {
    const imageBytes = downloadImageBytes(wallpaperItem.imageUrl);
    uploadBytesToDropbox(wallpaperItem.imagePath, imageBytes, accessToken);
    existingFiles.add(wallpaperItem.fileName);
    imagesUploaded = 1;
    console.log(`Uploaded image: ${wallpaperItem.imagePath} (${wallpaperItem.market})`);
  }

  if (!presence.metadataExists) {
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
