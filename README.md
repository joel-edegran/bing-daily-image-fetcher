# Bing Daily Image Fetcher

Automated Google Apps Script pipeline that fetches daily Bing wallpapers and metadata across prioritized markets and syncs unique motifs to Dropbox.

## Features

- **Prioritized market traversal:** Evaluates markets in order (`sv-SE`, `en-US`, `de-DE`, `fr-FR`, `ja-JP`, `pt-BR`, `en-IN`, `zh-CN`) so preferred market metadata wins when the same image appears in multiple regions.
- **Weekly motif deduplication:** Extracts the `OHR.<Motif>` identifier and ISO-8601 week (`YYYY-Www`), indexing existing Dropbox `YYYY/MM` folders via `files/list_folder` alongside an in-memory cache to skip duplicate motifs within the same week.
- **Paired image and metadata storage:** Uploads each unique wallpaper (`.jpg`/`.webp`) together with its corresponding `.json` metadata file.
- **Configurable Dropbox destination:** Reads `DROPBOX_BASE_FOLDER` from Google Apps Script **Script Properties** (defaults to `/BingWallpapers`).

## Project Structure

```text
bing-daily-image-fetcher/
├── .gitignore
├── README.md
├── appsscript.json
└── src/
    ├── Code.gs
    ├── bingClient.gs
    ├── deduplication.gs
    └── dropboxClient.gs
```

## Setup

1. Create a Dropbox app in the Dropbox App Console with the following scopes:
   - `files.metadata.read`
   - `files.content.write`
2. Open your Google Apps Script project and configure **Project Settings > Script Properties**:
   - `DROPBOX_APP_KEY`: Your Dropbox App Key
   - `DROPBOX_APP_SECRET`: Your Dropbox App Secret
   - `DROPBOX_REFRESH_TOKEN`: Your Dropbox OAuth refresh token
   - `DROPBOX_BASE_FOLDER` *(optional)*: Target base folder in Dropbox (default: `/BingWallpapers`)
3. Push the contents of `src/` to your Apps Script project (for example via `clasp push`).
4. Run `runBingWallpaperSync` manually once to verify authorization and logs, then configure a time-driven trigger (for example daily).

## Output Structure

Files are organized by year and month under the configured base folder:

```text
<DROPBOX_BASE_FOLDER>/
└── YYYY/
    └── MM/
        ├── OHR.<Motif>_<MarketAndId>_1920x1080.jpg
        └── OHR.<Motif>_<MarketAndId>_1920x1080.json
```