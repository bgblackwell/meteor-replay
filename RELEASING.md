# Releasing Meteor Replay

## Version numbers

The version lives in `VERSION`. `release.py` copies it into index.html, so never edit a stamp by hand. Numbers follow semantic versioning, `MAJOR.MINOR.PATCH`, always with three parts:

- **Patch** (0.27.1 → 0.27.2): fixes and small polish, with no new feature.
- **Minor** (0.27.2 → 0.28.0): a new feature or a visible change in how the app works.
- **Prerelease** (0.28.0-beta.1, 0.28.0-beta.2, …): a beta round that testers try before 0.28.0 itself. It sorts before 0.28.0.
- **1.0.0**: the first full public release, after the beta. Until then the major stays 0.

Every published release gets an annotated git tag `vX.Y.Z` and a line in CHANGELOG.md. Never reuse or move a tag that has been pushed. If a release is wrong, publish the next patch.

## Branches: Beta 1 and next

Beta 1 is v0.28.1 (tag `beta-1`), shared with family and friends on 2026-12-21. From then on:

- `main` is what the live site serves: releases, bug fixes, and the hourly data commits from the pipeline (see Data pipeline).
- `next` holds the next release (any-night replay and other enhancements). Astra bases feature handoff branches on `next`, and every handoff note names its target branch. Claude merges new work into `next`, never into main.
- Every fix released on main is merged into `next` straight away.
- When `next` is ready it is merged into main and released as 0.29.0 (Beta 2).

## Handoffs from the other AI

The other AI doesn't push, tag, merge into main or change version stamps. It commits each batch of work to its own local branch, `handoff/<topic>`, and writes a note to `handoffs/YYYY-MM-DD-topic.md` giving the base commit, what changed and why, what it tested, and anything unfinished. `handoffs/` (and `handoff/`) are in .gitignore, so notes never reach the public site.

Claude takes each batch through these steps:

1. Review the branch diff against the note and against its target branch (`main` for a Beta 1 fix, `next` for new work). Merge batches in the order their base commits imply.
2. Merge the branch in a separate worktree (never switch the branch of Ben's main folder) and test it on port 8001.
3. Version it with release.py, re-test, push, and verify the live site (steps 3 to 6 below).
4. Tell Ben what was published. Merged handoff branches can be deleted once they are on GitHub.

Ben's standing decision (2026-12-21): a handoff batch that passes review and tests is published without asking first. If a batch fails review or tests, it stays unpublished and Ben hears why. Any other work is still pushed only when Ben says publish.

## Steps

1. Build and test the change in a copy on port 8001. Copy it into the main folder only once it loads cleanly; the preview on port 8000 reloads by itself.
2. Commit the work with a plain message (for example "Fix the timeline label on phones"). The tree must be clean before the next step.
3. Cut the release:

   ```
   python3 release.py 0.27.2 "fix the timeline label on phones"
   ```

   This sets VERSION, updates every `?v=` stamp and the version pre-filled in the feedback form link, adds the CHANGELOG line, commits "v0.27.2: …" with Ben's GitHub no-reply address and creates the tag. It pushes nothing.
4. Check the page on port 8000 again and run the "Regressions to re-test every release" list in TESTING.md.
5. Once the release is cleared to publish (see Handoffs above), run the push command the script printed:

   ```
   git push origin main v0.27.2
   ```

6. Verify the live site. https://meteorreplay.com/ should serve files stamped with the new version after a normal refresh, with no console errors. Pages can take a minute or two.

Before step 3, run `python3 replays/pages.py check`. It fails if a replay page (`replays/`) is out of date or quotes a number that no longer matches its night, because GMN can revise old nights. Fix `replays/pages.json` and the story, then run `python3 replays/pages.py`. Also run `node hall/check.cjs`, which does the same for the Hall of Fame against the worldwide archive.

At any time, `python3 release.py check` confirms that all stamps in index.html match VERSION.

## Why the stamps matter

Browsers cache style.css, the scripts and the night data. The `?v=` stamp makes them fetch fresh copies, so nobody gets a half-old page. night.js passes its own stamp on to every `nights/*.json` request, so a data-only update still needs a release. The feedback link pre-fills the form's optional Version answer, so each response says which release it came from.

## Tags not to push

Local `backup-*` tags are safety copies and stay on this Mac.

## Data pipeline

Night data updates itself. `.github/workflows/data.yml` runs every hour at :17 on GitHub's servers, commits to `main` as github-actions[bot] ("Data: nights … updated (N new, M revised)"), then checks the live site serves the new files. Browsers that already have a night pick up a revision within 10 minutes (Pages caches for 600 s). Version stamps don't change for data.

Code, in `pipeline/`:

- `gmn.py` reads GMN: file listings, change detection against the manifest, complete-or-nothing downloads. It knows nothing about Albuquerque, so a second place (Beta 3) reuses it as is.
- `update.py` is one pass for this site: what to rebuild, building with trim.py, holds, alerts. State between passes is `pipeline/gmn-manifest.json` (each GMN monthly file's ETag, when the newest months were last rebuilt, held nights, and when GMN was last unreachable).
- `validate.py` checks a nights folder as the app reads it: Python ports of night.js's own night, index and Featured checks, index counts and brightness recomputed from every night, Featured picks that still exist, and the 16 shower example replays in sky.js. Place-independent apart from the build module it is given.
- `deploy.py` compares the live site with the commit and asks Pages for a build if they differ. `alerts.py` opens and closes the alert issues.
- `test_pipeline.py` runs every pass against a fake GMN (new nights, pending retries, hourly and historical revisions, holds, offline and stale alerts, corrupt files, failed downloads, failed deployments). The Data workflow runs it before every pass, and `.github/workflows/tests.yml` on every push that touches the pipeline, trim.py, night.js or sky.js.

How a pass decides what to do:

- **New nights:** every evening at least 8 hours past sunrise (trim.py `SETTLE`; measured Dec 2026: nights stopped changing 7–10 hours after sunrise) with no night file yet, up to 16 days back, is built from the one or two GMN daily files that cover it (1–13 MB each). A night that can't be built yet is reported as pending and tried again every pass, whether or not GMN's files changed.
- **Revisions to recent nights:** GMN rewrites its current monthly file (about 100 MB) and the last two weeks of daily files every hour. The two newest months are downloaded and every evening in them rebuilt at most every 6 hours (`HOT_HOURS` in update.py; set it to 1 to recheck every pass).
- **Revisions to older months:** any other monthly file whose ETag changes (GMN reprocessing its archive) is downloaded and its evenings rebuilt on the next pass.
- **GMN timing (measured 2026-12-23):** the current month's file and the daily files for the last 14 days were regenerated every hour, the daily files around :37–:47 UTC and the monthly file around :57–:00. The previous month gets a final update about two weeks into the new month. Older months change only when GMN reprocesses (most of 2025–2026 on 2026-10-28; 2018–2019 last in 2023). GMN answers HTTP 429 to rapid requests, so the code makes at most one request a second with a User-Agent naming this repository.

Checks before anything is committed: GMN's column header, file size against the manifest (under half fails the run), two builds that must match byte for byte, the archive checks in validate.py on a staging copy, `release.py check`, and a guard that refuses to commit any file other than `nights/*.json` and the manifest.

When something goes wrong:

- **GMN unreachable:** the pass changes nothing but records when it started. After 24 hours the issue "Data alert: GMN unreachable" opens; it closes on the first pass that gets through.
- **No new night for 3 days beyond the usual wait:** "Data alert: archive stale" opens, and closes when a newer night is published.
- **A published night GMN's new data would cut below half (old count 20 or more), no longer build, or lose a shower example:** the night is kept as it was and "Data held: DATE" opens. It closes itself when GMN restores the night. If the change is real, run the workflow by hand with "allow drops" ticked.
- **Schema change, corrupt file or failed check:** the run fails, nothing is committed, GitHub emails Ben.
- **Live site behind:** the run asks Pages for a build and waits up to 15 minutes, then fails. Every later pass checks again, so a failed deployment is retried hourly.

Operating it:

- **Runs:** https://github.com/bgblackwell/meteor-replay/actions/workflows/data.yml. "Run workflow" starts a pass by hand; "dry run" builds and checks without committing.
- **Locally:** `python3 -B pipeline/update.py --output <copy>/nights --manifest <copy>/gmn-manifest.json` does a pass against a copy.
- **Pausing:** on that page, ··· → Disable workflow (Enable to resume). GitHub also disables scheduled workflows after 60 days without commits; data commits count.
- **Releases:** `main` gets data commits between releases. Before cutting a release on `next`, run `git fetch origin && git merge origin/main` so the release is a fast-forward of main. Don't rebuild or edit `nights/` on `next`; the pipeline owns it.
- **Full rebuild:** `python3 trim.py` still rebuilds every year from `~/Meteor Replay cache` (about 90 s once the files are cached) and writes the same bytes the pipeline does. Use it only after changing the build rules, and publish the result as a release; the pipeline carries on from its manifest.
- **QA after a rule change:** `python3 -B -m unittest pipeline/test_pipeline.py`, `python3 -B test_nights.py`, `python3 -B test_featured.py`, the Beta 1 fixture (5,398), and a few nights per year at 300× with no console errors. `test_visible_counts_match_viewer` pins counts for five nights; if GMN revises those nights, update its numbers.

## Hosting limits (GitHub Pages)

The published site must stay under 1 GB, with a soft bandwidth limit of 100 GB a month and about 10 builds an hour (https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits). The site is about 176 MB (2018–2026). A first visit downloads only the page, scripts, `years.json`, one year index and the selected night: about 0.7 MB compressed for Geminid night, so 100 GB covers roughly 140,000 such visits a month. Quieter nights are much smaller.
