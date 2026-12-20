# Geminid night replay

A replay of the night of December 13, 2026, during the Geminid meteor shower, seen from Albuquerque. The page draws real meteors recorded by Global Meteor Network cameras onto an all-sky dome, a round view of the whole sky as if you were lying on your back looking straight up.

## Preview

To preview: double-click start.command (the first time, right-click it and choose Open if macOS warns), or run python3 serve.py in Terminal. It opens http://localhost:8000. Save any file and the page reloads by itself; untick Auto to use the Reload button instead. Press Ctrl+C or close the Terminal window to stop.

## Data credit

Meteor data: [Global Meteor Network](https://globalmeteornetwork.org/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Stars, constellation lines and the Milky Way: [d3-celestial](https://github.com/ofrohn/d3-celestial) by Olaf Frohn, BSD-3-Clause; star data from Hipparcos. Rebuild stars.js and milkyway.js from the files in raw/ with python3 stars.py.
