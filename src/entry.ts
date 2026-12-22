// Declare the global Apps Script entry point defined in Code.gs.
declare function runBingWallpaperSync(): Record<string, number>;

(globalThis as Record<string, unknown>).runBingWallpaperSync = runBingWallpaperSync;