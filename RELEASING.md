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

6. Verify the live site. https://bgblackwell.github.io/meteor-replay/ should serve files stamped with the new version after a normal refresh, with no console errors. Pages can take a minute or two.

At any time, `python3 release.py check` confirms that all stamps in index.html match VERSION.

## Why the stamps matter

Browsers cache style.css, the scripts and the night data. The `?v=` stamp makes them fetch fresh copies, so nobody gets a half-old page. night.js passes its own stamp on to every `nights/*.json` request, so a data-only update still needs a release. The feedback link pre-fills the form's optional Version answer, so each response says which release it came from.

## Tags not to push

Local `backup-*` tags are safety copies and stay on this Mac.

## Data pipeline

Night data updates itself. `.github/workflows/data.yml` runs `pipeline/update.py` on GitHub every hour at :17 and commits to `main` as github-actions[bot] ("Data: nights … updated (N new, M revised)"). Pages then serves the new nights within a few minutes; browsers that already have a night pick up a revision within 10 minutes (Pages caches for 600 s). Version stamps don't change for data.

- **How it finds changes:** each pass reads GMN's monthly directory listing (one small request) and compares every monthly summary with `pipeline/gmn-manifest.json` (ETag, size, time). Only months whose ETag moved are downloaded (gzip), and only the evenings those months cover are rebuilt. That catches new nights and GMN's revisions to any month, old or new, on the pass after GMN posts them, whatever time of day that is.
- **GMN timing (measured 2026-12-23):** GMN regenerates the current month's summary several times a day (19:58 and 20:54 UTC that evening, for example) and keeps re-solving each day's trajectories for about 14 days. The previous month's file gets a final update about two weeks into the new month. Older months change only when GMN reprocesses its archive (most of 2025–2026 was regenerated on 2026-10-28; 2018–2019 last changed in 2023). GMN answers HTTP 429 to rapid requests, so the script makes at most one request a second and sends a User-Agent naming this repository.
- **When a night appears:** once a summary generated at least 24 hours after its sunrise includes it (trim.py `SETTLE`). With GMN's schedule that is usually the second evening after the night.
- **Checks before anything is committed:** GMN's column header, file size against the manifest (a file under half its previous size fails the run), two independent builds that must match byte for byte, every written night (fields, row shape, times inside the night, at most 40,000 meteors), every index against the night files, `release.py check`, and a guard that refuses to commit any file other than `nights/*.json` and the manifest.
- **When something goes wrong:** if GMN can't be reached the pass logs a warning and changes nothing; the next pass tries again. A schema change, a corrupt file or a failed check fails the run, commits nothing, and GitHub emails Ben. A published night that GMN's new summary would cut below half (old count 20 or more), or no longer build at all, is kept as it was, and the run opens an issue "Data held: DATE". If GMN really revised it, run the workflow by hand with "allow drops" ticked, then close the issue.
- **Running it by hand:** Actions → Data → Run workflow. "Dry run" builds and checks without committing. Locally, `python3 -B pipeline/update.py --output <copy>/nights --manifest <copy>/gmn-manifest.json` does the same pass against a copy.
- **Pausing it:** Actions → Data → ··· → Disable workflow (Enable to resume). GitHub also disables scheduled workflows after 60 days without commits to the repository.
- **Releases:** `main` now gets data commits between releases. Before cutting a release on `next`, run `git fetch origin && git merge origin/main` so the release is a fast-forward of main. Don't rebuild or edit `nights/` on `next`; the pipeline owns it.
- **Full rebuild:** `python3 trim.py` still rebuilds every year from `~/Meteor Replay cache` (about 90 s once the files are cached) and writes the same bytes the pipeline does. Use it only after changing the build rules, and publish the result as a release; the pipeline carries on from its manifest.
- **QA after a rule change:** `python3 -B test_nights.py`, `python3 -B test_featured.py`, the Beta 1 fixture (5,398), and a few nights per year at 300× with no console errors. `test_visible_counts_match_viewer` pins counts for five nights; if GMN reprocesses those months, update its numbers.

## Hosting limits (GitHub Pages)

The published site must stay under 1 GB, with a soft bandwidth limit of 100 GB a month and about 10 builds an hour (https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits). The site is about 176 MB (2018–2026). A first visit downloads only the page, scripts, `years.json`, one year index and the selected night: about 0.7 MB compressed for Geminid night, so 100 GB covers roughly 140,000 such visits a month. Quieter nights are much smaller.
