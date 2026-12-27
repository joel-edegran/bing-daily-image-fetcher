const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const DROPBOX_TOKEN_URL = "https://api.dropboxapi.com/oauth2/token";
const DROPBOX_UPLOAD_URL = "https://content.dropboxapi.com/2/files/upload";

export interface WallpaperMetadataPayload {
  market?: string;
  startDate?: string;
  fileName?: string;
  baseName?: string;
  imagePath?: string;
  metadataPath?: string;
  imageUrl?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Obtains a fresh Dropbox OAuth2 access token using stored script properties.
 */
export function getDropboxAccessToken(): string {
  const properties = PropertiesService.getScriptProperties();
  const refreshToken = properties.getProperty("DROPBOX_REFRESH_TOKEN");
  const appKey = properties.getProperty("DROPBOX_APP_KEY");
  const appSecret = properties.getProperty("DROPBOX_APP_SECRET");

  if (!refreshToken || !appKey || !appSecret) {
    throw new Error(
      "Missing Dropbox OAuth credentials in ScriptProperties (DROPBOX_REFRESH_TOKEN, DROPBOX_APP_KEY, DROPBOX_APP_SECRET)."
    );
  }

  const response = UrlFetchApp.fetch(DROPBOX_TOKEN_URL, {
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

  if (statusCode !== HTTP_OK) {
    throw new Error(`Dropbox token refresh failed with HTTP ${statusCode}: ${responseText}`);
  }

  const tokenPayload = JSON.parse(responseText) as { access_token?: string };
  if (!tokenPayload.access_token) {
    throw new Error("Dropbox token response did not include an access_token.");
  }

  return tokenPayload.access_token;
}

/**
 * Downloads raw bytes from the target wallpaper image URL.
 */
export function downloadImageBytes(
  imageUrl: string | undefined
): GoogleAppsScript.Byte[] {
  if (!imageUrl) {
    throw new Error("Image URL is required to download wallpaper bytes.");
  }

  const response = UrlFetchApp.fetch(imageUrl, {
    method: "get",
    muteHttpExceptions: true
  });

  const statusCode = response.getResponseCode();
  if (statusCode !== HTTP_OK) {
    throw new Error(`Failed to download image from "${imageUrl}" with HTTP ${statusCode}.`);
  }

  return response.getBlob().getBytes();
}

/**
 * Uploads raw bytes or a UTF-8 string to an exact Dropbox file path.
 */
export function uploadBytesToDropbox(
  dropboxPath: string,
  content: unknown,
  accessToken: string
): void {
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

  const response = UrlFetchApp.fetch(DROPBOX_UPLOAD_URL, {
    method: "post",
    contentType: "application/octet-stream",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Dropbox-API-Arg": dropboxApiArg
    },
    payload: content as GoogleAppsScript.URL_Fetch.Payload,
    muteHttpExceptions: true
  });

  const statusCode = response.getResponseCode();
  if (statusCode === HTTP_OK) {
    return;
  }

  const responseText = response.getContentText();
  if (statusCode === HTTP_CONFLICT && responseText.includes("conflict")) {
    return;
  }

  throw new Error(
    `Dropbox upload failed for "${dropboxPath}" with HTTP ${statusCode}: ${responseText}`
  );
}

/**
 * Builds the UTF-8 JSON content written alongside each wallpaper file.
 */
export function buildMetadataJsonPayload(wallpaperItem: WallpaperMetadataPayload): string {
  const document = {
    market: wallpaperItem.market,
    startDate: wallpaperItem.startDate,
    fileName: wallpaperItem.fileName,
    baseName: wallpaperItem.baseName,
    imagePath: wallpaperItem.imagePath,
    metadataPath: wallpaperItem.metadataPath,
    imageUrl: wallpaperItem.imageUrl,
    bingMetadata: wallpaperItem.metadata ?? {}
  };

  return JSON.stringify(document, null, 2);
}
