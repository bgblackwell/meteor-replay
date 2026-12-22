# Meteor Replay

Explore recorded meteors from Albuquerque, New Mexico. The default replay opens the December 2026 Geminids. The page draws real meteors recorded by Global Meteor Network cameras onto an all-sky dome, a round view of the whole sky as if you were lying on your back looking straight up.

## Preview

To preview: double-click start.command (the first time, right-click it and choose Open if macOS warns), or run python3 serve.py in Terminal. It opens http://localhost:8000. Save any file and the page reloads by itself; untick Auto to refresh manually. Press Ctrl+C or close the Terminal window to stop.

## Five observing nights

Use the local server, not file URLs. Append one of these queries to the preview address.

- `?night=2026-01-22` — quiet winter night
- `?night=2026-08-12` — Perseids
- `?night=2026-12-09` — 10:56:44 PM fireball
- `?night=2026-12-13` — Geminids (default)
- `?night=2026-12-15` — 2:02:03 AM fireball on December 16

Each key is the Albuquerque evening date. The timeline covers approximate sunset to sunrise. The public counts reflect local visibility and camera coverage.

The checked-in JSON is ready to play. To rebuild, run `python3 trim.py` with Python 3.9+ and the system time zone database. It refreshes every year already in `nights/years.json` plus the current year, adding any newly complete nights, and regenerates the indexes, markers and featured list. Use `--year YYYY` to build a specific year. A whole year caches about 900 MB of GMN monthly files in a sibling folder named Meteor Replay cache. Use `--cache PATH` to choose a different location outside the site. A cached month is reused until manually replaced. Delete a month's file to fetch GMN's latest revision. Revised source files may change totals. A night counts as complete once its source file was generated at least a day after sunrise.

Nights run from December 1, 2018, when GMN's monthly summaries begin. Evenings with no GMN trajectories anywhere have no file and show as unavailable. The build reads [monthly GMN summaries](https://globalmeteornetwork.org/data/traj_summary_data/monthly/), removes duplicate IDs (the newest source wins), sets aside peaks brighter than −10 and the known US0009 photometry fault (Sep 2021 to Mar 2023, see PHOTOMETRY_FAULTS in trim.py), and keeps trajectories with at least two path samples above the local horizon. The viewer applies the brightness limit. `trim.py` repeats that limit in Python only to fill each year's index. Shower names use the [IAU Meteor Data Center](https://iaumdc.astro.sk/downloads). Times use the [NOAA solar approximation](https://gml.noaa.gov/grad/solcalc/solareqns.PDF).

## Time and data checks

Run `python3 -B test_nights.py` offline. The index in `nights/years.json` lists available year files. Each year file, such as `nights/2025.json`, has `nights`, mapping each evening date to its visible meteor count, brightest apparent magnitude and local sunset and sunrise, and `peaks`, the shower peak evenings. A night whose brightest meteor reaches −4.5 from Albuquerque also gets a `fireball` time, which the calendar marks with ☄. Peak evenings are computed for any year from each shower's peak solar longitude (trim.py SHOWER_PEAKS, IMO values): the evening before the sunrise closest to the moment the Sun reaches it. The calendar reads counts from the annual index. Featured uses a separate generated list in `nights/featured.json`. Night requests carry night.js's `?v=` stamp, so each release refreshes cached data. The viewer measures elapsed seconds from Albuquerque noon in UTC, including sunset and excluding sunrise. A time change during playback changes the local clock label without adding or removing elapsed time. On those nights the table and inspector include MST or MDT.

Use `python3 trim.py --include-test-nights --output ../meteor-qa-nights` to build the five examples plus four boundary dates separately. Keep test files out of the release folder. A missing or unusable source stops the build before anything is written. Every source's header is checked first. A night with no usable rows, or one whose new source has under half the meteors of the existing file, is kept as it was and listed at the end (override with `--allow-drops`). Files are replaced only when complete, and only if they changed, so a rerun on the same sources changes nothing. A valid source can still yield zero visible events. The checks cannot establish individual camera uptime or detect every gap in a source file.

## Data credit

Meteor data: [Global Meteor Network](https://globalmeteornetwork.org/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Stars and constellation lines: [d3-celestial](https://github.com/ofrohn/d3-celestial) by Olaf Frohn, BSD-3-Clause; star data from Hipparcos. Rebuild stars.js from the files in raw/ with python3 stars.py.

## Featured nights

Each index build considers the whole local archive. Up to six showers come first. The leading named stream must account for at least 25% of all visible meteors on a night with 500 or more. Retain its busiest evening across all years, breaking ties by earlier date. Rank by total visible count, independent of predicted peak dates.

Next consider every trajectory with an unrounded apparent magnitude of −4.5 or brighter. Select in order by brightest (−6 or brighter), longest duration (at least 3 s), widest path (at least 30°), then highest duration times angular span (at least 2 s and 30°). Span is the angular separation of the first and last above-horizon samples. Duration is the recorded duration. Ties use brightness, evening and trajectory ID. Each winner reserves that night and both neighboring dates. Skip unavailable slots. No annual quotas.

In trim.py, FEATURED_EXCLUDE removes evening dates, FEATURED_SHOWERS pins qualifying evenings, and FEATURED_FIREBALLS maps award keys to qualifying trajectory IDs. Resolve conflicting pins before rebuilding. The calendar keeps its own markers. Featured playback links use the exact trajectory ID in the meteor query parameter.
