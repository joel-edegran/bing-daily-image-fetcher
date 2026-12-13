/**
 * Obtains a fresh Dropbox OAuth2 access token using stored script properties.
 *
 * Expected ScriptProperties keys:
 * - DROPBOX_REFRESH_TOKEN
 * - DROPBOX_APP_KEY
 * - DROPBOX_APP_SECRET
 *
 * @return {string}
 */
function getDropboxAccessToken() {
  const properties = PropertiesService.getScriptProperties();
  const refreshToken = properties.getProperty("DROPBOX_REFRESH_TOKEN");
  const appKey = properties.getProperty("DROPBOX_APP_KEY");
  const appSecret = properties.getProperty("DROPBOX_APP_SECRET");

  if (!refreshToken || !appKey || !appSecret) {
    throw new Error(
      "Missing Dropbox OAuth credentials in ScriptProperties (DROPBOX_REFRESH_TOKEN, DROPBOX_APP_KEY, DROPBOX_APP_SECRET)."
    );
  }

  const response = UrlFetchApp.fetch("https://api.dropboxapi.com/oauth2/token", {
    method: "post",
    payload: {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: appKey,
      client_secret: appSecret
    },
    muteHttpExceptions: true
  });

  const statusCode = response.getResponseCode();
  const responseText = response.getContentText();

  if (statusCode !== 200) {
    throw new Error(`Dropbox token refresh failed with HTTP ${statusCode}: ${responseText}`);
  }

  const tokenPayload = JSON.parse(responseText);
  if (!tokenPayload.access_token) {
    throw new Error("Dropbox token response did not include an access_token.");
  }

  return tokenPayload.access_token;
}

/**
 * Downloads a wallpaper image from its resolved URL and uploads both the image
 * and its matching .json metadata file to Dropbox.
 *
 * @param {Object} wallpaperItem Normalized wallpaper item from bingClient.gs.
 * @param {string} accessToken Valid Dropbox OAuth access token.
 * @param {Object} [options] Optional flags ({ skipExistingImage: boolean }).
 * @return {Object} Summary of uploaded artifacts for this wallpaper item.
 */
function saveWallpaperAndMetadataToDropbox(wallpaperItem, accessToken, options) {
  if (!wallpaperItem || !wallpaperItem.imagePath || !wallpaperItem.metadataPath) {
    throw new Error("Invalid wallpaperItem: missing imagePath or metadataPath.");
  }

  const skipExistingImage = Boolean(options && options.skipExistingImage);
  let imageUploaded = false;
  let metadataUploaded = false;

  if (!skipExistingImage) {
    const imageBytes = downloadImageBytes(wallpaperItem.imageUrl);
    uploadBytesToDropbox(wallpaperItem.imagePath, imageBytes, accessToken);
    imageUploaded = true;
  }

  const jsonPayload = buildMetadataJsonPayload(wallpaperItem);
  uploadBytesToDropbox(wallpaperItem.metadataPath, jsonPayload, accessToken);
  metadataUploaded = true;

  return {
    imagePath: wallpaperItem.imagePath,
    metadataPath: wallpaperItem.metadataPath,
    imageUploaded: imageUploaded,
    metadataUploaded: metadataUploaded
  };
}

/**
 * Downloads raw bytes from the target wallpaper image URL.
 *
 * @param {string} imageUrl
 * @return {Array<number>|GoogleAppsScript.Base.Blob}
 */
function downloadImageBytes(imageUrl) {
  if (!imageUrl) {
    throw new Error("Image URL is required to download wallpaper bytes.");
  }

  const response = UrlFetchApp.fetch(imageUrl, {
    method: "get",
    muteHttpExceptions: true
  });

  const statusCode = response.getResponseCode();
  if (statusCode !== 200) {
    throw new Error(`Failed to download image from "${imageUrl}" with HTTP ${statusCode}.`);
  }

  return response.getBlob().getBytes();
}

/**
 * Uploads raw bytes or a UTF-8 string to an exact Dropbox file path.
 *
 * @param {string} dropboxPath Target path (for example, "/BingWallpapers/2026/12/file.jpg").
 * @param {Array<number>|string} content Bytes array or UTF-8 string content.
 * @param {string} accessToken Valid Dropbox OAuth access token.
 */
function uploadBytesToDropbox(dropboxPath, content, accessToken) {
  if (!dropboxPath) {
    throw new Error("Dropbox destination path is required for upload.");
  }
  if (!accessToken) {
    throw new Error("Dropbox access token is required for upload.");
  }

  const dropboxApiArg = JSON.stringify({
    path: dropboxPath,
    mode: "add",
    autorename: false,
    mute: true
  });

  const response = UrlFetchApp.fetch("https://content.dropboxapi.com/2/files/upload", {
    method: "post",
    contentType: "application/octet-stream",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Dropbox-API-Arg": dropboxApiArg
    },
    payload: content,
    muteHttpExceptions: true
  });

  const statusCode = response.getResponseCode();
  if (statusCode === 200) {
    return;
  }

  const responseText = response.getContentText();
  if (statusCode === 409 && responseText && responseText.includes("conflict")) {
    return;
  }

  throw new Error(
    `Dropbox upload failed for "${dropboxPath}" with HTTP ${statusCode}: ${responseText}`
  );
}

/**
 * Builds the UTF-8 JSON content written alongside each wallpaper file.
 *
 * @param {Object} wallpaperItem
 * @return {string}
 */
function buildMetadataJsonPayload(wallpaperItem) {
  const document = {
    market: wallpaperItem.market,
    startDate: wallpaperItem.startDate,
    fileName: wallpaperItem.fileName,
    baseName: wallpaperItem.baseName,
    imagePath: wallpaperItem.imagePath,
    metadataPath: wallpaperItem.metadataPath,
    imageUrl: wallpaperItem.imageUrl,
    bingMetadata: wallpaperItem.metadata || {}
  };

  return JSON.stringify(document, null, 2);
}