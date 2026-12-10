# Site Mirror Cloner

[Versão em português](README.md)

Mirrors a web page and the assets it references (CSS, JS, images, fonts) into a local folder, rewrites references to the local files, and compares the result against the original with a normalized hash. Built for backup, migration, and visual auditing of sites **you own or are authorized to copy**.

## What it does

- Downloads the page HTML plus up to 260 referenced assets, following assets cited inside downloaded CSS/JS.
- Rewrites references in the HTML to local files, producing an offline-browsable preview.
- Compares the mirrored HTML with the original via normalized hash and shows the first difference when they don't match.
- Captures screenshots of the original and the mirror side by side for visual checking (optional, uses Playwright).
- Packages the mirror as a `.zip` download (currently Windows only, via PowerShell).

## Running it

Requirement: Node.js 18 or newer. The server has no runtime dependencies.

```bash
npm start
```

Open `http://127.0.0.1:5178`, paste the page URL, and start the mirror. Results land in `output/<timestamp>-<site>/`, with the preview at `/preview/<id>/index.html`.

For the visual comparison screenshots, install Playwright and Chromium:

```bash
npm install
npx playwright install chromium
```

Without them the mirror still works; screenshots are skipped and the error shows in the job report.

Change the port with the `PORT` variable:

```bash
PORT=8080 npm start
```

## Limits

- Mirrors **one page**, not the whole site: links to other pages still point at the original.
- HTML is fetched as the server delivers it, without executing JavaScript. Content that only appears after browser rendering may be missing.
- Pages behind a login are not accessed: the tool uses no credentials or cookies of yours.
- Cap of 260 assets per mirror and a 12s timeout per asset; failed assets are listed in the job report.
- The `.zip` download uses PowerShell's `Compress-Archive`, so it only works on Windows. Elsewhere, use the `output/` folder directly.

## Responsible use

Use it on your own sites or with the owner's permission: a backup before a migration, archiving a landing page that is going offline, a before/after comparison of a redesign. Don't use it to republish someone else's content, brand, or layout as your own.

## License

MIT. See [LICENSE](LICENSE).
