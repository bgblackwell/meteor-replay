# Releasing Meteor Replay

## Version numbers

The version lives in `VERSION`. `release.py` copies it into index.html, so never edit a stamp by hand. Numbers follow semantic versioning, `MAJOR.MINOR.PATCH`, always with three parts:

- **Patch** (0.27.1 → 0.27.2): fixes and small polish, with no new feature.
- **Minor** (0.27.2 → 0.28.0): a new feature or a visible change in how the app works.
- **Prerelease** (0.28.0-beta.1, 0.28.0-beta.2, …): a beta round that testers try before 0.28.0 itself. It sorts before 0.28.0.
- **1.0.0**: the first full public release, after the beta. Until then the major stays 0.

Every published release gets an annotated git tag `vX.Y.Z` and a line in CHANGELOG.md. Never reuse or move a tag that has been pushed. If a release is wrong, publish the next patch.

## Steps

1. Build and test the change in a copy on port 8001. Copy it into the main folder only once it loads cleanly; the preview on port 8000 reloads by itself.
2. Commit the work with a plain message (for example "Fix the timeline label on phones"). The tree must be clean before the next step.
3. Cut the release:

   ```
   python3 release.py 0.27.2 "fix the timeline label on phones"
   ```

   This sets VERSION, updates every `?v=` stamp and the version in the feedback link, adds the CHANGELOG line, commits "v0.27.2: …" with Ben's GitHub no-reply address and creates the tag. It pushes nothing.
4. Check the page on port 8000 again and run the "Regressions to re-test every release" list in TESTING.md.
5. Only when Ben says publish, run the push command the script printed:

   ```
   git push origin main v0.27.2
   ```

6. Verify the live site. https://bgblackwell.github.io/meteor-replay/ should serve files stamped with the new version after a normal refresh, with no console errors. Pages can take a minute or two.

At any time, `python3 release.py check` confirms that all stamps in index.html match VERSION.

## Why the stamps matter

Browsers cache style.css and the scripts. The `?v=` stamp makes them fetch fresh copies, so nobody gets a half-old page. The feedback link carries the version too, so each bug report says which release it came from.

## Tags not to push

Local `backup-*` tags are safety copies and stay on this Mac.
