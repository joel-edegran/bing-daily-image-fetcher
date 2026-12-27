import { type BingWallpaperItem } from "./bingClient";

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const DROPBOX_METADATA_URL = "https://api.dropboxapi.com/2/files/get_metadata";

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
  if (statusCode === HTTP_CONFLICT && bodyText.includes("not_found")) {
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
