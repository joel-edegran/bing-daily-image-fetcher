import { type BingWallpaperItem, extractWallpaperMotifId } from "./bingClient";

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const DROPBOX_METADATA_URL = "https://api.dropboxapi.com/2/files/get_metadata";
const DROPBOX_NOT_FOUND = "not_found";

export interface SnapshotPresence {
  imageExists: boolean;
  metadataExists: boolean;
  allExist: boolean;
}

export interface FolderSnapshotIndex {
  fileNames: Set<string>;
  motifIds: Set<string>;
}

/**
 * Checks whether a file already exists at the given Dropbox path.
 */
export function dropboxFileExists(filePath: string, accessToken: string): boolean {
  if (!filePath) {
    throw new Error("Dropbox file path is required for existence check.");
  }
  if (!accessToken) {
    throw new Error("Dropbox access token is required for existence check.");
  }

  const response = UrlFetchApp.fetch(DROPBOX_METADATA_URL, {
    method: "post",
    contentType: "application/json",
    headers: {
      Authorization: `Bearer ${accessToken}`
    },
    payload: JSON.stringify({
      path: filePath,
      include_media_info: false,
      include_deleted: false,
      include_has_explicit_shared_members: false
    }),
    muteHttpExceptions: true
  });

  const statusCode = response.getResponseCode();
  if (statusCode === HTTP_OK) {
    return true;
  }

  const bodyText = response.getContentText();
  if (statusCode === HTTP_CONFLICT && bodyText.includes(DROPBOX_NOT_FOUND)) {
    return false;
  }

  throw new Error(
    `Dropbox metadata check failed for "${filePath}" with HTTP ${statusCode}: ${bodyText}`
  );
}

/**
 * Determines whether a wallpaper entry should be skipped because its target
 * image file already exists in Dropbox (normalized by bingClient.ts).
 */
export function isWallpaperAlreadyInDropbox(
  wallpaperItem: BingWallpaperItem,
  accessToken: string
): boolean {
  if (!wallpaperItem?.imagePath) {
    return false;
  }

  return dropboxFileExists(wallpaperItem.imagePath, accessToken);
}

/**
 * Builds a folder snapshot index containing both exact file names and normalized motif IDs.
 */
export function buildFolderSnapshotIndex(fileNames: Iterable<string>): FolderSnapshotIndex {
  const nameSet = new Set<string>();
  const motifSet = new Set<string>();

  for (const fileName of fileNames) {
    if (!fileName) {
      continue;
    }

    nameSet.add(fileName);
    const motifId = extractWallpaperMotifId(fileName);
    if (motifId) {
      motifSet.add(motifId);
    }
  }

  return {
    fileNames: nameSet,
    motifIds: motifSet
  };
}

/**
 * Records an uploaded file and its motif ID in the folder snapshot index.
 */
export function recordSnapshotFile(
  snapshot: FolderSnapshotIndex,
  fileName: string,
  motifId?: string
): void {
  if (!fileName) {
    return;
  }

  snapshot.fileNames.add(fileName);
  const resolvedMotifId = motifId || extractWallpaperMotifId(fileName);
  if (resolvedMotifId) {
    snapshot.motifIds.add(resolvedMotifId);
  }
}

/**
 * Evaluates image and metadata presence against a pre-fetched folder snapshot.
 */
export function inspectSnapshotPresence(
  existingFiles: ReadonlySet<string>,
  fileName: string,
  metadataFileName: string,
  snapshot?: FolderSnapshotIndex,
  motifId?: string
): SnapshotPresence {
  const imageExists =
    existingFiles.has(fileName) ||
    Boolean(motifId && snapshot?.motifIds.has(motifId));
  const metadataExists =
    existingFiles.has(metadataFileName) ||
    Boolean(motifId && snapshot?.motifIds.has(motifId));

  return {
    imageExists,
    metadataExists,
    allExist: imageExists && metadataExists
  };
}
