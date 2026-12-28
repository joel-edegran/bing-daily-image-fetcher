const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const DROPBOX_TOKEN_URL = "https://api.dropboxapi.com/oauth2/token";
const DROPBOX_UPLOAD_URL = "https://content.dropboxapi.com/2/files/upload";
const DROPBOX_LIST_FOLDER_URL = "https://api.dropboxapi.com/2/files/list_folder";
const DROPBOX_LIST_FOLDER_CONTINUE_URL = "https://api.dropboxapi.com/2/files/list_folder/continue";
const DROPBOX_PATH_NOT_FOUND = "path/not_found";
const DROPBOX_UPLOAD_CONFLICT = "conflict";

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

export interface DropboxFolderFileEntry {
  name: string;
  clientModified?: string;
  serverModified?: string;
  modifiedAtMs?: number;
}

interface DropboxListEntry {
  [".tag"]?: string;
  name?: string;
  client_modified?: string;
  server_modified?: string;
}

interface DropboxListResponse {
  entries?: DropboxListEntry[];
  has_more?: boolean;
  cursor?: string;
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
  if (statusCode === HTTP_CONFLICT && responseText.includes(DROPBOX_UPLOAD_CONFLICT)) {
    return;
  }

  throw new Error(
    `Dropbox upload failed for "${dropboxPath}" with HTTP ${statusCode}: ${responseText}`
  );
}

/**
 * Lists all file entries directly inside a Dropbox folder, exhausting cursor pagination.
 */
export function listDropboxFolderEntries(
  folderPath: string,
  accessToken: string
): DropboxFolderFileEntry[] {
  const entries: DropboxFolderFileEntry[] = [];

  let response = UrlFetchApp.fetch(DROPBOX_LIST_FOLDER_URL, {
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

  if (statusCode === HTTP_CONFLICT && responseText.includes(DROPBOX_PATH_NOT_FOUND)) {
    return entries;
  }

  if (statusCode !== HTTP_OK) {
    throw new Error(
      `Dropbox list_folder failed for "${folderPath}" with HTTP ${statusCode}: ${responseText}`
    );
  }

  let listingData = JSON.parse(responseText) as DropboxListResponse;
  collectFileEntries(listingData.entries, entries);

  while (listingData.has_more && listingData.cursor) {
    response = UrlFetchApp.fetch(DROPBOX_LIST_FOLDER_CONTINUE_URL, {
      method: "post",
      contentType: "application/json",
      headers: {
        Authorization: `Bearer ${accessToken}`
      },
      payload: JSON.stringify({
        cursor: listingData.cursor
      }),
      muteHttpExceptions: true
    });

    statusCode = response.getResponseCode();
    responseText = response.getContentText();

    if (statusCode !== HTTP_OK) {
      throw new Error(
        `Dropbox list_folder/continue failed for "${folderPath}" with HTTP ${statusCode}: ${responseText}`
      );
    }

    listingData = JSON.parse(responseText) as DropboxListResponse;
    collectFileEntries(listingData.entries, entries);
  }

  return entries;
}

/**
 * Lists all file names directly inside a Dropbox folder, exhausting cursor pagination.
 */
export function listDropboxFolderFileNames(folderPath: string, accessToken: string): string[] {
  return listDropboxFolderEntries(folderPath, accessToken).map((entry) => entry.name);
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

function collectFileEntries(
  rawEntries: DropboxListEntry[] | undefined,
  targetEntries: DropboxFolderFileEntry[]
): void {
  if (!Array.isArray(rawEntries)) {
    return;
  }

  for (const entry of rawEntries) {
    if (entry?.[".tag"] !== "file" || !entry.name) {
      continue;
    }

    const clientModified = entry.client_modified;
    const serverModified = entry.server_modified;
    const modifiedAtMs = parseTimestampMs(clientModified) ?? parseTimestampMs(serverModified);

    targetEntries.push({
      name: entry.name,
      clientModified,
      serverModified,
      modifiedAtMs
    });
  }
}

function parseTimestampMs(isoTimestamp: string | undefined): number | undefined {
  if (!isoTimestamp) {
    return undefined;
  }

  const parsed = Date.parse(isoTimestamp);
  return Number.isFinite(parsed) ? parsed : undefined;
}
