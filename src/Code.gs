const BING_MARKETS = [
  "sv-SE",
  "en-US",
  "de-DE",
  "fr-FR",
  "ja-JP",
  "pt-BR",
  "en-IN",
  "zh-CN"
];

const DEFAULT_DROPBOX_BASE_FOLDER = "/BingWallpapers";

/**
 * Entry point for scheduled or manual execution. Collects unique Bing
 * wallpapers across markets (first occurrence wins), indexes target Dropbox
 * folders once, and uploads missing images and/or JSON metadata files.
 *
 * @return {Object} Execution summary counters.
 */
function runBingWallpaperSync() {
  const accessToken = getDropboxAccessToken();
  const baseFolder = getDropboxBaseFolder();
  const candidatesByMotif = new Map();

  const summary = {
    marketsProcessed: 0,
    itemsEvaluated: 0,
    imagesUploaded: 0,
    metadataUploaded: 0,
    skipped: 0,
    errors: 0
  };

  // Phase 1: Collect unique motifs in BING_MARKETS priority order.
  for (const market of BING_MARKETS) {
    summary.marketsProcessed += 1;

    let wallpapers = [];
    try {
      wallpapers = fetchBingWallpapers(market);
    } catch (error) {
      summary.errors += 1;
      console.error(`Failed to fetch wallpapers for market "${market}": ${error.message}`);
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
          `Failed normalizing item "${item.fileName || item.imageUrl}" (${market}): ${error.message}`
        );
      }
    }
  }

  // Phase 2: Index existing Dropbox files once per target YYYY/MM folder.
  const folderSnapshots = new Map();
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
        `Failed to list Dropbox folder "${item.folderPath}": ${error.message}`
      );
    }
  }

  // Phase 3: Upload missing JPG and/or backfill missing JSON from archive span.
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
        `Failed processing item "${item.fileName}" (${item.market}): ${error.message}`
      );
    }
  }

  console.log(`Bing wallpaper sync completed: ${JSON.stringify(summary)}`);
  return summary;
}

/**
 * Resolves the Dropbox base folder from Script Properties, falling back to
 * DEFAULT_DROPBOX_BASE_FOLDER ("/BingWallpapers").
 *
 * @return {string}
 */
function getDropboxBaseFolder() {
  const rawValue = PropertiesService.getScriptProperties().getProperty("DROPBOX_BASE_FOLDER");
  const trimmed = String(rawValue || "").trim();
  const candidate = trimmed || DEFAULT_DROPBOX_BASE_FOLDER;
  const withLeadingSlash = candidate.startsWith("/") ? candidate : `/${candidate}`;
  return withLeadingSlash.replace(/\/+$/, "") || DEFAULT_DROPBOX_BASE_FOLDER;
}

/**
 * Lists file names in a Dropbox folder using files/list_folder and
 * files/list_folder/continue. Returns an empty array if the folder does not
 * exist yet.
 *
 * @param {string} folderPath
 * @param {string} accessToken
 * @return {string[]}
 */
function listDropboxFolderFileNames(folderPath, accessToken) {
  const fileNames = [];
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

  let data = JSON.parse(responseText);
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

    data = JSON.parse(responseText);
    collectFileNamesFromEntries(data.entries, fileNames);
  }

  return fileNames;
}

/**
 * Appends file entry names from a Dropbox list_folder payload.
 *
 * @param {Array<Object>} entries
 * @param {string[]} targetNames
 */
function collectFileNamesFromEntries(entries, targetNames) {
  if (!Array.isArray(entries)) {
    return;
  }

  for (const entry of entries) {
    if (entry && entry[".tag"] === "file" && entry.name) {
      targetNames.push(entry.name);
    }
  }
}

/**
 * Extracts motif identifier, ISO week, base name, and Dropbox paths
 * under <baseFolder>/YYYY/MM/.
 *
 * @param {Object} wallpaperItem
 * @param {string} baseFolder
 * @return {Object}
 */
function enrichWallpaperIdentity(wallpaperItem, baseFolder) {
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
    imageId: imageId,
    isoWeek: isoWeek,
    baseName: baseName,
    fileName: fileName,
    metadataFileName: metadataFileName,
    folderPath: folderPath,
    imagePath: `${folderPath}/${fileName}`,
    metadataPath: `${folderPath}/${metadataFileName}`
  };
}

/**
 * Extracts the normalized motif name from an OHR filename (for example,
 * "OHR.BlueDanube_DE-DE4416388051_1920x1080.jpg" -> "bluedanube"), with
 * fallback to digits or normalized base name.
 *
 * @param {string} sourceText
 * @param {string} [fallbackBaseName]
 * @return {string}
 */
function extractImageId(sourceText, fallbackBaseName) {
  const cleanName = sourceText.split("?")[0].split("/").pop();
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

/**
 * Computes ISO-8601 week string (for example, "2026-W50") from YYYYMMDD
 * or current UTC date.
 *
 * @param {string} [startDateStr]
 * @return {string}
 */
function computeIsoWeek(startDateStr) {
  let dateObj;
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
  const weekNo = Math.ceil((((dateObj - yearStart) / 86400000) + 1) / 7);

  return `${weekYear}-W${String(weekNo).padStart(2, "0")}`;
}

/**
 * Extracts YYYY/MM from existing paths or startDate.
 *
 * @param {Object} wallpaperItem
 * @return {string}
 */
function extractYearMonthPath(wallpaperItem) {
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

/**
 * Resolves the file base name without extension.
 *
 * @param {Object} wallpaperItem
 * @param {string} sourceText
 * @param {string} imageId
 * @return {string}
 */
function resolveBaseName(wallpaperItem, sourceText, imageId) {
  if (wallpaperItem.baseName) {
    return String(wallpaperItem.baseName);
  }
  const lastSegment = sourceText.split("?")[0].split("/").pop();
  const stripped = lastSegment.replace(/\.(jpg|jpeg|webp|png|json)$/i, "");
  return stripped || imageId;
}

/**
 * Resolves image file extension, preferring .jpg or .webp when present.
 *
 * @param {string} sourceText
 * @return {string}
 */
function resolveImageExtension(sourceText) {
  const cleanText = sourceText.split("?")[0];
  const extMatch = cleanText.match(/\.(jpg|jpeg|webp)$/i);
  if (extMatch) {
    const normalized = extMatch[1].toLowerCase();
    return normalized === "jpeg" ? ".jpg" : `.${normalized}`;
  }
  return ".jpg";
}

/**
 * Evaluates a single normalized wallpaper item against the folder snapshot Set
 * and uploads missing image and/or JSON metadata files.
 *
 * @param {Object} wallpaperItem
 * @param {Set<string>} existingFiles
 * @param {string} accessToken
 * @return {Object}
 */
function processWallpaperItemWithSnapshot(wallpaperItem, existingFiles, accessToken) {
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
    imagesUploaded: imagesUploaded,
    metadataUploaded: metadataUploaded,
    skipped: false
  };
}
