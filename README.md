# Energy Social Media Dashboard

One-page dashboard of the X (Twitter) and Facebook handles of the Energy Department, BSPHCL and every Electric Supply Division of NBPDCL and SBPDCL.

## Files

| File | What it is |
|---|---|
| `index.html` | The dashboard. Works on its own: open it in any browser, or publish it with GitHub Pages. |
| `data/handle_stats.json` | Followers, page status and latest Facebook post date for each division's handles. |
| `data/dept_pages.json` | The same for the four main department pages. |

## Where the numbers come from

- **Divisions, officers and handle links:** read live from the *Divisions* tab of the Supply Network Directory Google Sheet each time the page opens. This works only when the sheet is shared as "Anyone with the link – Viewer". If it isn't, the page uses the copy saved inside `index.html`.
- **Followers and last-post dates:** what X and Facebook show publicly without logging in, saved in the `data/` files. Anything not shown publicly is left out.

## Publishing with GitHub Pages

Settings → Pages → Source: *Deploy from a branch* → Branch: `main`, folder `/ (root)` → Save. The dashboard then opens at `https://<account>.github.io/energy-social-media/`.

## Automatic weekly update (GitHub Actions)

`.github/workflows/update-stats.yml` runs `scripts/update-stats.mjs` every Monday at 07:17 IST. The script:

1. reads the Divisions tab of the Google Sheet,
2. opens every X and Facebook page in a headless browser, without logging in,
3. writes new `data/handle_stats.json` and `data/dept_pages.json`, and commits them.

If fewer than half the divisions can be read (for example, because X or Facebook blocks the runner), the run fails and the previous files are kept.

One-time setup:

- **Settings → Actions → General → Workflow permissions:** choose *Read and write permissions*, then Save.
- **The sheet:** share it as "Anyone with the link – Viewer". If you'd rather not, publish only the Divisions tab (File → Share → Publish to web → Divisions → CSV) and save that link as the repository secret `SHEET_CSV_URL` (Settings → Secrets and variables → Actions).
- **First run:** Actions tab → *Update social media stats* → *Run workflow*. The log lists every division it read.

To update by hand instead, replace the two files in `data/`. The page reads them every time it opens, so you don't need to change `index.html`.
