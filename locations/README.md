# Local location study

From the repository root, run `python3 preview_locations.py /path/to/cache` with streamfulldata.txt and GMN traj_summary_monthly_202608.txt and traj_summary_monthly_202612.txt. Visit http://localhost:8735/?locations=1 and select the location under the date. This Python adapter is for local evaluation only. Do not deploy it.

The study fixtures cover Aug 12 and Dec 2–18, 2026. sample.json stores [name, latitude, longitude, elevation in km, region, IANA time zone] and counts indexed by city then date. City index 0 is the existing Albuquerque archive. Keep the order stable for pilot URLs. grid.gz contains gzip-compressed little-endian unsigned 16-bit counts in date order, then latitude +60 to −60 and longitude −180 to +179 in one-degree steps at sea level. The raster blends grid colors. Selecting an unmarked point reads its nearest grid sample. Neither the raster nor the hand-curated place list is a global geocoder.

Counts derived from [Global Meteor Network](https://globalmeteornetwork.org/data/trajectories/) monthly trajectories under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), filtered, projected and aggregated for the study. Sample city counts are independent of the grid and can drift as source data changes. Replace these static study fixtures with a reproducible, version-matched pipeline before release.

Boundary data from Natural Earth 1:110m via world-atlas and 2017 US Census via us-atlas 3.0.1, simplified to shared state lines for the US overlay. Both sources are public domain.
