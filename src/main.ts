import {
  type BingWallpaperItem,
  computeIsoWeek,
  extractWallpaperMotifId,
  fetchBingWallpapers,
  normalizeWallpaperPaths
} from "./bingClient";
import {
  type FolderSnapshotIndex,
  buildFolderSnapshotIndex,
  findSnapshotDuplicateMotifs,
  inspectSnapshotPresence,
  recordSnapshotFile
} from "./deduplication";
import {
  buildMetadataJsonPayload,
  downloadImageBytes,
  getDropboxAccessToken,
  listDropboxFolderEntries,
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
const DROPBOX_BASE_FOLDER_PROPERTY_KEY = "DROPBOX_BASE_FOLDER";

export interface SyncSummary {
  marketsProcessed: number;
  itemsEvaluated: number;
  imagesUploaded: number;
  metadataUploaded: number;
  skipped: number;
  duplicateMotifsFound: number;
  errors: number;
}

export interface SyncIoAdapters {
  getScriptProperty: (key: string) => string | null;
  fetchUrl: (
    url: string,
    params: GoogleAppsScript.URL_Fetch.URLFetchRequestOptions
  ) => GoogleAppsScript.URL_Fetch.HTTPResponse;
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
 * Entry point for scheduled or manual execution using default Apps Script globals.
 */
export function runBingWallpaperSync(): SyncSummary {
  return runBingWallpaperSyncWithIO({
    getScriptProperty: (key: string): string | null =>
      PropertiesService.getScriptProperties().getProperty(key),
    fetchUrl: (url: string, params: GoogleAppsScript.URL_Fetch.URLFetchRequestOptions) =>
      UrlFetchApp.fetch(url, params)
  });
}

/**
 * Orchestrates Bing wallpaper synchronization against injected IO adapters.
 */
export function runBingWallpaperSyncWithIO(adapters: SyncIoAdapters): SyncSummary {
  const accessToken = getDropboxAccessToken();
  const baseFolder = resolveDropboxBaseFolder(adapters.getScriptProperty);
  const candidatesByMotif = new Map<string, EnrichedWallpaperItem>();

  const summary: SyncSummary = {
    marketsProcessed: 0,
    itemsEvaluated: 0,
    imagesUploaded: 0,
    metadataUploaded: 0,
    skipped: 0,
    duplicateMotifsFound: 0,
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

  const folderSnapshots = new Map<string, FolderSnapshotIndex | null>();
  for (const item of candidatesByMotif.values()) {
    if (folderSnapshots.has(item.folderPath)) {
      continue;
    }

    try {
      const entries = listDropboxFolderEntries(item.folderPath, accessToken);
      const snapshot = buildFolderSnapshotIndex(entries);
      folderSnapshots.set(item.folderPath, snapshot);

      const duplicates = findSnapshotDuplicateMotifs(snapshot);
      summary.duplicateMotifsFound += duplicates.length;
      for (const duplicate of duplicates) {
        console.warn(
          `Duplicate ${duplicate.kind} motif in "${item.folderPath}" within 7d (${duplicate.motifId}, span=${duplicate.spanDays}d, keep=${duplicate.keep}, remove=${duplicate.removeCandidates.join(", ")}): ${duplicate.fileNames.join(", ")}`
        );
      }
    } catch (error) {
      summary.errors += 1;
      folderSnapshots.set(item.folderPath, null);
      console.error(
        `Failed to list Dropbox folder "${item.folderPath}": ${getErrorMessage(error)}`
      );
    }
  }

  for (const item of candidatesByMotif.values()) {
    const snapshot = folderSnapshots.get(item.folderPath);
    if (!snapshot) {
      continue;
    }

    try {
      const result = processWallpaperItemWithSnapshot(item, snapshot, accessToken);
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

function resolveDropboxBaseFolder(getScriptProperty: (key: string) => string | null): string {
  const rawValue = getScriptProperty(DROPBOX_BASE_FOLDER_PROPERTY_KEY);
  const trimmedValue = String(rawValue ?? "").trim();
  const candidatePath = trimmedValue || DEFAULT_DROPBOX_BASE_FOLDER;
  const normalizedPath = candidatePath.startsWith("/") ? candidatePath : `/${candidatePath}`;
  return normalizedPath.replace(/\/+$/, "") || DEFAULT_DROPBOX_BASE_FOLDER;
}

function enrichWallpaperIdentity(
  wallpaperItem: BingWallpaperItem,
  baseFolder: string
): EnrichedWallpaperItem {
  const paths = normalizeWallpaperPaths({
    baseFolder,
    startDate: wallpaperItem.startDate,
    fileName: wallpaperItem.fileName,
    baseName: wallpaperItem.baseName,
    imageUrl: wallpaperItem.imageUrl,
    imagePath: wallpaperItem.imagePath,
    metadataPath: wallpaperItem.metadataPath
  });
  const sourceText = String(
    wallpaperItem.fileName || wallpaperItem.imageUrl || wallpaperItem.imagePath || ""
  );
  const imageId = extractWallpaperMotifId(sourceText, wallpaperItem.baseName);
  const isoWeek = computeIsoWeek(wallpaperItem.startDate);

  return {
    ...wallpaperItem,
    imageId,
    isoWeek,
    baseName: paths.baseName,
    fileName: paths.fileName,
    metadataFileName: paths.metadataFileName,
    folderPath: paths.folderPath,
    imagePath: paths.imagePath,
    metadataPath: paths.metadataPath
  };
}

function processWallpaperItemWithSnapshot(
  wallpaperItem: EnrichedWallpaperItem,
  snapshot: FolderSnapshotIndex,
  accessToken: string
): ProcessResult {
  const metadataFileName = wallpaperItem.metadataFileName || `${wallpaperItem.baseName}.json`;
  const presence = inspectSnapshotPresence(
    snapshot.fileNames,
    wallpaperItem.fileName,
    metadataFileName,
    snapshot,
    wallpaperItem.imageId
  );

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
    recordSnapshotFile(snapshot, wallpaperItem.fileName, wallpaperItem.imageId);
    imagesUploaded = 1;
    console.log(`Uploaded image: ${wallpaperItem.imagePath} (${wallpaperItem.market})`);
  }

  if (!presence.metadataExists) {
    const jsonPayload = buildMetadataJsonPayload(wallpaperItem);
    uploadBytesToDropbox(wallpaperItem.metadataPath, jsonPayload, accessToken);
    recordSnapshotFile(snapshot, metadataFileName, wallpaperItem.imageId);
    metadataUploaded = 1;
    console.log(`Uploaded metadata: ${wallpaperItem.metadataPath} (${wallpaperItem.market})`);
  }

  return {
    imagesUploaded,
    metadataUploaded,
    skipped: false
  };
}
