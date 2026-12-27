# Bing Daily Image Fetcher

Automated Google Apps Script pipeline written in TypeScript that fetches daily Bing wallpapers and metadata across prioritized markets and syncs unique motifs to Dropbox.

## Features

* **Prioritized market traversal:** Evaluates markets in order (`sv-SE`, `en-US`, `de-DE`, `fr-FR`, `ja-JP`, `pt-BR`, `en-IN`, `zh-CN`) so the first occurrence wins when the same motif appears in multiple regions.
* **Motif and snapshot deduplication:** Deduplicates motifs in memory across markets during each run and indexes target `YYYY/MM` Dropbox folders via `files/list_folder` (with cursor pagination) to skip already uploaded files.
* **Paired image and metadata storage:** Uploads each unique wallpaper (`.jpg`/`.webp`, preferring JPEG) together with its corresponding `.json` metadata file.
* **Configurable Dropbox destination:** Reads `DROPBOX_BASE_FOLDER` from Google Apps Script **Script Properties** (defaults to `/BingWallpapers`).
* **Decoupled IO adapters:** Isolates `PropertiesService` and `UrlFetchApp` behind explicit adapters in `src/entry.ts` and `src/main.ts`.

## Project Structure

```text
bing-daily-image-fetcher/
├── .gitignore
├── README.md
├── appsscript.json
├── package.json
├── dist/
│   └── Code.gs
└── src/
    ├── entry.ts
    ├── main.ts
    ├── bingClient.ts
    ├── deduplication.ts
    └── dropboxClient.ts
```

## Setup

1. Create a Dropbox app in the Dropbox App Console with the following scopes:
   * `files.metadata.read`
   * `files.content.write`
2. Open your Google Apps Script project and configure **Project Settings > Script Properties**:
   * `DROPBOX_APP_KEY`: Your Dropbox App Key
   * `DROPBOX_APP_SECRET`: Your Dropbox App Secret
   * `DROPBOX_REFRESH_TOKEN`: Your Dropbox OAuth refresh token
   * `DROPBOX_BASE_FOLDER` *(optional)*: Target base folder in Dropbox (default: `/BingWallpapers`)
3. Install dependencies and verify types with `pnpm install` and `pnpm run typecheck`.
4. Bundle and push to Apps Script with `pnpm run push` (runs `esbuild` into `dist/Code.gs` and `clasp push`).
5. Run `runBingWallpaperSync` manually once to verify authorization and logs, then configure a time-driven trigger (for example daily).

## Output Structure

Files are organized by year and month under the configured base folder:

```text
<DROPBOX_BASE_FOLDER>/
└── YYYY/
    └── MM/
        ├── OHR.<Motif>_<MarketAndId>_1920x1080.jpg
        └── OHR.<Motif>_<MarketAndId>_1920x1080.json
```