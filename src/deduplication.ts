import { type BingWallpaperItem, extractWallpaperMotifId } from "./bingClient";

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const DROPBOX_METADATA_URL = "https://api.dropboxapi.com/2/files/get_metadata";
const DROPBOX_NOT_FOUND = "not_found";
const MILLISECONDS_PER_DAY = 86_400_000;
const DUPLICATE_WINDOW_DAYS = 7;
const DUPLICATE_WINDOW_MS = DUPLICATE_WINDOW_DAYS * MILLISECONDS_PER_DAY;

export type SnapshotAssetKind = "image" | "metadata";

export interface SnapshotPresence {
  imageExists: boolean;
  metadataExists: boolean;
  allExist: boolean;
}

export interface SnapshotFileEntry {
  name: string;
  modifiedAtMs?: number;
}

export interface FolderSnapshotIndex {
  fileNames: Set<string>;
  motifIds: Set<string>;
  entriesByKindAndMotif: Map<string, SnapshotFileEntry[]>;
}

export interface DuplicateMotifReport {
  kind: SnapshotAssetKind;
  motifId: string;
  fileNames: string[];
  keep: string;
  removeCandidates: string[];
  spanDays: number | null;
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
 * Builds a folder snapshot index from file names or metadata entries.
 */
export function buildFolderSnapshotIndex(
  entries: Iterable<string | SnapshotFileEntry>
): FolderSnapshotIndex {
  const nameSet = new Set<string>();
  const motifSet = new Set<string>();
  const entriesByKindAndMotif = new Map<string, SnapshotFileEntry[]>();

  for (const entry of entries) {
    const normalized = normalizeSnapshotEntry(entry);
    if (!normalized) {
      continue;
    }

    nameSet.add(normalized.name);
    const motifId = extractWallpaperMotifId(normalized.name);
    const kind = classifySnapshotAssetKind(normalized.name);
    if (!motifId || !kind) {
      continue;
    }

    motifSet.add(motifId);
    const key = buildKindMotifKey(kind, motifId);
    const bucket = entriesByKindAndMotif.get(key) ?? [];
    bucket.push(normalized);
    entriesByKindAndMotif.set(key, bucket);
  }

  return {
    fileNames: nameSet,
    motifIds: motifSet,
    entriesByKindAndMotif
  };
}

/**
 * Finds image and metadata motif duplicates whose distinct files fall within the 1-week window.
 */
export function findSnapshotDuplicateMotifs(
  snapshot: FolderSnapshotIndex,
  windowMs: number = DUPLICATE_WINDOW_MS
): DuplicateMotifReport[] {
  const reports: DuplicateMotifReport[] = [];

  for (const [key, bucket] of snapshot.entriesByKindAndMotif.entries()) {
    const uniqueByName = new Map<string, SnapshotFileEntry>();
    for (const item of bucket) {
      const existing = uniqueByName.get(item.name);
      if (!existing || (item.modifiedAtMs ?? 0) > (existing.modifiedAtMs ?? 0)) {
        uniqueByName.set(item.name, item);
      }
    }

    const files = [...uniqueByName.values()];
    if (files.length < 2) {
      continue;
    }

    const [kindRaw, motifId] = splitKindMotifKey(key);
    const kind = kindRaw as SnapshotAssetKind;
    const spanDays = computeMaxPairwiseSpanDays(files, windowMs);
    if (spanDays === null) {
      continue;
    }

    const orderedByAge = [...files].sort((a, b) => {
      const aTime =
        typeof a.modifiedAtMs === "number" && Number.isFinite(a.modifiedAtMs)
          ? a.modifiedAtMs
          : Number.POSITIVE_INFINITY;
      const bTime =
        typeof b.modifiedAtMs === "number" && Number.isFinite(b.modifiedAtMs)
          ? b.modifiedAtMs
          : Number.POSITIVE_INFINITY;

      if (aTime !== bTime) {
        return aTime - bTime;
      }
      return a.name.localeCompare(b.name);
    });

    const keep = orderedByAge[0].name;
    const removeCandidates = orderedByAge
      .slice(1)
      .map((file) => file.name)
      .sort();

    reports.push({
      kind,
      motifId,
      fileNames: files.map((file) => file.name).sort(),
      keep,
      removeCandidates,
      spanDays
    });
  }

  return reports.sort((a, b) =>
    a.kind === b.kind ? a.motifId.localeCompare(b.motifId) : a.kind.localeCompare(b.kind)
  );
}

/**
 * Records an uploaded file and its motif ID in the folder snapshot index.
 */
export function recordSnapshotFile(
  snapshot: FolderSnapshotIndex,
  fileName: string,
  motifId?: string,
  modifiedAtMs: number = Date.now()
): void {
  if (!fileName) {
    return;
  }

  snapshot.fileNames.add(fileName);
  const resolvedMotifId = motifId || extractWallpaperMotifId(fileName);
  if (resolvedMotifId) {
    snapshot.motifIds.add(resolvedMotifId);
  }

  const kind = classifySnapshotAssetKind(fileName);
  if (!resolvedMotifId || !kind) {
    return;
  }

  const key = buildKindMotifKey(kind, resolvedMotifId);
  const bucket = snapshot.entriesByKindAndMotif.get(key) ?? [];
  if (!bucket.some((entry) => entry.name === fileName)) {
    bucket.push({ name: fileName, modifiedAtMs });
    snapshot.entriesByKindAndMotif.set(key, bucket);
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

function normalizeSnapshotEntry(entry: string | SnapshotFileEntry): SnapshotFileEntry | null {
  if (typeof entry === "string") {
    return entry ? { name: entry } : null;
  }
  return entry?.name ? entry : null;
}

function classifySnapshotAssetKind(fileName: string): SnapshotAssetKind | null {
  if (/\.json$/i.test(fileName)) {
    return "metadata";
  }
  if (/\.(jpg|jpeg|webp)$/i.test(fileName)) {
    return "image";
  }
  return null;
}

function buildKindMotifKey(kind: SnapshotAssetKind, motifId: string): string {
  return `${kind}:${motifId}`;
}

function splitKindMotifKey(key: string): [string, string] {
  const separatorIndex = key.indexOf(":");
  return [key.slice(0, separatorIndex), key.slice(separatorIndex + 1)];
}

function computeMaxPairwiseSpanDays(
  files: SnapshotFileEntry[],
  windowMs: number
): number | null {
  const timestamps = files
    .map((file) => file.modifiedAtMs)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));

  if (timestamps.length < 2) {
    return null;
  }

  let minSpanMs = Number.POSITIVE_INFINITY;
  for (let i = 0; i < timestamps.length; i += 1) {
    for (let j = i + 1; j < timestamps.length; j += 1) {
      const diff = Math.abs(timestamps[i] - timestamps[j]);
      if (diff < minSpanMs) {
        minSpanMs = diff;
      }
    }
  }

  if (minSpanMs > windowMs) {
    return null;
  }

  return Math.round((minSpanMs / MILLISECONDS_PER_DAY) * 10) / 10;
}
