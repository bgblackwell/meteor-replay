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

- `main` is what the live site serves: Beta 1 plus bug fixes only, released as 0.28.2, 0.28.3 and so on.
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
