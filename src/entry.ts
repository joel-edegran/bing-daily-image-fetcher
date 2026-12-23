import { runBingWallpaperSync } from "./main";

(globalThis as Record<string, unknown>).runBingWallpaperSync = runBingWallpaperSync;