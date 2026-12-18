# Changelog

## 1.0.0 - 2026-12-18

First tagged release.

### Added
- Skips files that are already downloaded at the right size, so a folder can be re-run safely.
- Stop button, and a Retry failed button that re-runs only the files that failed.
- Selected file count and total size shown before downloading.
- Automatic retries (3 attempts) for network errors and temporary MediaFire errors.
- Downloads go to a `.part` file first and are renamed when complete.
- A bare folder key is accepted as well as a full link.
- Test suite (`npm test`) with a fake MediaFire, and a `package.json`.
- `start.bat` respects the `PORT` environment variable.
- MIT license.

### Security
- Rejects requests with an unexpected Host or Origin header, so other websites cannot use the local server to write files or read folders (CSRF and DNS rebinding).
- Download links are checked to be on `mediafire.com` before they are fetched, including redirects and links found in page HTML.
- Safer destination-path check that also works when saving to a drive root, plus handling for Windows reserved names (`CON`, `NUL`...) and trailing dots or spaces.
- Security headers on the page; unknown URLs now return 404.

### Fixed
- `gitignore` was missing its leading dot and had no effect; it is now `.gitignore`.
- Requests no longer hang forever: timeouts on API and page lookups, and an oversized request body now ends the request instead of leaving it open.
- Cancelling in the browser now stops the server-side transfer and removes the partial file.
- `Content-Length` is no longer sent for compressed responses, which could truncate browser downloads.
- A clear message when the port is already in use.
