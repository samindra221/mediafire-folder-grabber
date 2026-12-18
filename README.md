# MediaFire Folder Grabber

A small local web tool that lists every file in a public MediaFire folder (including subfolders) and downloads them all in one click. It can save straight to a folder on your computer, so your browser never asks where to save each file.

## Requirements

- [Node.js](https://nodejs.org) 18 or newer (no packages to install)

## Run it

**Windows:** double-click `start.bat`.

**Any system:**

```bash
node server.js
```

Then open http://localhost:3000.

## Use it

1. Paste a public MediaFire folder link, for example `https://www.mediafire.com/folder/abc123xyz/MyFolder`. A bare folder key also works.
2. Click **Load files**.
3. Untick anything you don't want. The summary shows how many files and how much data are selected.
4. Leave **Save directly** ticked to save into the folder shown (default: `Downloads/MediaFire`), or untick it to use normal browser downloads.
5. Click **Download all**. Use **Stop** to cancel, and **Retry failed** to try again only the files that failed.

Running the same folder again is safe: files that are already there with the right size are skipped (shown with ↷).

## Notes

- Works with public folders only. Password-protected or removed files are skipped and show a ✗ (hover it for the reason).
- Network hiccups are retried automatically (up to 3 attempts per file).
- Files are written as `name.part` first and renamed when complete, so a cancelled or broken download is never mistaken for a finished one.
- The server only listens on `127.0.0.1`, so it is reachable from your own computer only. It also rejects requests that come from other websites or other host names, so a page open in another tab cannot use it to write files to your disk.
- Set a different port with the `PORT` environment variable:
  - macOS / Linux: `PORT=3001 node server.js`
  - Windows (cmd): `set PORT=3001 && start.bat`
- Only download files you have the right to download. This tool is not affiliated with MediaFire.

## Tests

```bash
npm test
```

The tests use a fake MediaFire, so they need no internet connection.

## How it works

The server reads the folder through MediaFire's public API, finds each file's direct link, and streams the file to disk (or to your browser). A small server is needed because MediaFire blocks direct requests from web pages. Only `mediafire.com` addresses are ever fetched.

## License

[MIT](LICENSE)
