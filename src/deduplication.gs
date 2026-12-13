/**
 * Checks whether a file already exists at the given Dropbox path.
 *
 * @param {string} filePath Full Dropbox path (for example, "/BingWallpapers/2026/12/OHR.Example_SV-SE1234_1920x1080.jpg").
 * @param {string} accessToken Valid Dropbox OAuth access token.
 * @return {boolean}
 */
function dropboxFileExists(filePath, accessToken) {
  if (!filePath) {
    throw new Error("Dropbox file path is required for existence check.");
  }
  if (!accessToken) {
    throw new Error("Dropbox access token is required for existence check.");
  }

  const response = UrlFetchApp.fetch("https://api.dropboxapi.com/2/files/get_metadata", {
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
  if (statusCode === 200) {
    return true;
  }

  if (statusCode === 409) {
    const bodyText = response.getContentText();
    if (bodyText && bodyText.includes("not_found")) {
      return false;
    }
  }

  throw new Error(
    `Dropbox metadata check failed for "${filePath}" with HTTP ${statusCode}: ${response.getContentText()}`
  );
}

/**
 * Determines whether a wallpaper entry should be skipped because its target
 * image file already exists in Dropbox.
 *
 * @param {Object} wallpaperItem Normalized wallpaper item from bingClient.gs.
 * @param {string} accessToken Valid Dropbox OAuth access token.
 * @return {boolean}
 */
function isWallpaperAlreadyInDropbox(wallpaperItem, accessToken) {
  if (!wallpaperItem || !wallpaperItem.imagePath) {
    return false;
  }

  return dropboxFileExists(wallpaperItem.imagePath, accessToken);
}