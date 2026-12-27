import {
  type SyncIoAdapters,
  type SyncSummary,
  runBingWallpaperSyncWithIO
} from "./main";

declare const globalThis: {
  runBingWallpaperSync?: () => SyncSummary;
};

function createAppsScriptSyncAdapters(): SyncIoAdapters {
  return {
    getScriptProperty: (key: string): string | null =>
      PropertiesService.getScriptProperties().getProperty(key),
    fetchUrl: (url: string, params: GoogleAppsScript.URL_Fetch.URLFetchRequestOptions) =>
      UrlFetchApp.fetch(url, params)
  };
}

/**
 * Executes the Bing wallpaper synchronization using Apps Script IO adapters.
 */
export function runBingWallpaperSync(): SyncSummary {
  return runBingWallpaperSyncWithIO(createAppsScriptSyncAdapters());
}

globalThis.runBingWallpaperSync = runBingWallpaperSync;
