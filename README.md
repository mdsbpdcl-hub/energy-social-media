# Energy Social Media Dashboard

One-page dashboard of the X (Twitter) and Facebook handles of the Energy Department, BSPHCL and every Electric Supply Division of NBPDCL and SBPDCL.

## Files

| File | What it is |
|---|---|
| `index.html` | The dashboard. Open it in any browser, or publish it with GitHub Pages. |
| `data/handle_stats.json` | Followers, page status and latest Facebook post date for each division's handles. |
| `data/dept_pages.json` | The same for the four main department pages. |

## Where the numbers come from

- **Divisions, officers and handle links:** loaded live each time the page opens. If the live list can't be reached, the page uses the copy saved inside `index.html`.
- **Followers and last-post dates:** what X and Facebook show publicly without logging in, saved in the `data/` files. Anything not shown publicly is left out.

## Automatic update every 3 hours

`.github/workflows/update-stats.yml` runs `scripts/update-stats.mjs` every 3 hours (06:47, 09:47, 12:47, 15:47, 18:47 and 21:47 IST; GitHub sometimes starts scheduled runs late). It opens every X and Facebook page in a headless browser without logging in, saves each Facebook Page's newest post (date, short text, link, picture), writes new `data/handle_stats.json` and `data/dept_pages.json`, and commits them. If fewer than half the divisions can be read, the run fails and the previous files are kept.

To run it by hand: Actions tab → *Update social media stats* → *Run workflow*.
