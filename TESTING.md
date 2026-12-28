# Testing Meteor Replay

This file is for a tester who has never seen the app. It says where the app is, what every part should do, what you can check against numbers, and how to report a problem.

## Where it is

- Live site: https://meteorreplay.com/
- Code (public, read-only for testers): https://github.com/bgblackwell/meteor-replay
- No accounts, passwords or keys are needed. Everything is public and runs in the browser.
- Send feedback (in the menu) opens a Google Form with the app version filled in. No sign-in is needed.
- Testers should not push to the repository. Report problems instead (template at the end).

## Keep testing out of the usage stats

- Local previews (localhost, or the Mac's address on your Wi-Fi) never send usage data.
- Scripted browsers (Playwright, Selenium, headless Chrome) never send it either.
- Before testing the live site by hand, open https://meteorreplay.com/?usage=off once in that browser. Sharing stays off there until you tick Share usage data under Privacy settings in the menu. Private windows forget it, so open that link first in every new one.

## Running it locally (optional)

Needs Python 3 and nothing else.

```
git clone https://github.com/bgblackwell/meteor-replay.git
cd meteor-replay
python3 serve.py            # then open http://localhost:8000
```

`serve.py` is a development server only. It turns off caching and adds a small "Auto" checkbox in the bottom-left corner that reloads the page when files change. It hides in full screen to keep Exit reachable. The checkbox must never appear on the live site.

## File map

| File | What it is |
|---|---|
| index.html | The page: header, menu, sky, timeline, controls, meteor panel, About dialog |
| style.css | All styling, including the phone layout |
| sky.js | All behaviour: sky drawing, playback, picking, meteor player, zoom |
| explore.js | The header, menu, About, Hall of Fame and Upcoming showers |
| hall/picks.json | The Hall of Fame records. `node hall/check.cjs` checks them against the archive |
| night.js | Date validation, night loading and failure messages |
| stars.js | 5,044 stars and 89 constellation figures |
| space.js | Where the Moon is, and a meteoroid's orbit. `node test_space.cjs` checks both |
| serve.py, start.command | Local preview server (not used by the live site) |
| stars.py, trim.py | Build stars.js and the yearly index and nightly files in nights/ |

## What the app is

Every Albuquerque evening from December 1, 2018 to the latest complete night (December 19, 2026 in this build), from sunset to sunrise. Open any night with `?night=YYYY-MM-DD` or the calendar under the date heading. The plain address opens December 13, 2026 (Geminids). Check the evening date in Albuquerque even when the device is in another time zone. The figures below apply to this snapshot of the monthly files.

| Query | Local start and end | Bars | Visible |
| --- | --- | --- | --- |
| ?night=2026-01-22 | 5:24 PM – 7:11 AM MST | 83 | 63 |
| ?night=2026-08-12 | 8:00 PM – 6:24 AM MDT | 63 | 534 |
| ?night=2026-12-09 | 4:55 PM – 7:04 AM MST | 85 | 1,093 |
| ?night=2026-12-13 | 4:56 PM – 7:07 AM MST | 86 | 5,449 |
| ?night=2026-12-15 | 4:56 PM – 7:08 AM MST | 86 | 783 |

Under Brightest, replay the first meteor on both added nights. Expect 10:56:44 PM on December 9 (−5.0 mag, estimated 584 g, 3.36 s) and 2:02:03 AM on December 16 (−6.4 mag, 0.77 s). The latter is part of the December 15 evening. Verify Back to sky restores the previous view.

Check Back and Forward, the player and Back to sky on each date. Verify that 2026-02-30 is invalid, 2018-11-30 is before the archive begins and a future night is not yet available. A failed JSON request should show a connection message without silently substituting another night.

For Stage B, run `python3 -B test_nights.py` and use the separate QA output described in README as the nights directory in a scratch preview. Set the browser to a different time zone. Check these Albuquerque evenings.

- 2024-02-29 ends March 1. 2025-12-31 ends January 1, 2026.
- 2026-03-07 jumps from 1:59 AM MST to 3:00 AM MDT in one minute.
- 2026-10-31 moves from 1:59 AM MDT to 1:00 AM MST in one minute. Confirm the slider, full-screen clock, table and inspector identify the zone. The playhead must keep moving forward.
- In a browser override, substitute an empty meteors array. Confirm a usable timeline, no shower tags and an empty list in each mode. Duplicate an event ID instead and confirm playback is withheld. Verify a failed index or night request never falls back to the default.

For the frozen Beta 1 control, run `python3 trim.py --beta1-fixture /tmp/meteor-beta1.json` in a clone containing the beta-1 tag. Override the December JSON request in a test browser with this file. Expect 6,942 above the horizon, 5,398 visible, 84 ten-minute bins, and identical event IDs and rankings to beta-1. The revised monthly source alone changes the visible count to 5,449 even at fixed bounds.

Data sources:
- Meteors: Global Meteor Network, CC BY 4.0.
- Stars and constellation lines: d3-celestial by Olaf Frohn (BSD-3-Clause), star data from Hipparcos.
- Shower dates and speeds: American Meteor Society December 2026 activity outlooks.

## Features and expected behaviour

### Site header and menu
- A bar at the top holds the logo, Explore, Upcoming showers (from 821 px wide) and the menu button. It stays put on a computer. On a phone it slides away while scrolling down and returns on scrolling up. Full screen hides it.
- The menu opens under its button, which turns into ×. It holds How it works, About Meteor Replay, Send feedback and Privacy settings. How it works and Privacy settings open inside the menu, with ‹ Menu to go back.
- × , Escape, or a click or tap outside closes it, and focus returns to the button. That outside tap must do nothing to the page behind. Tab goes round the menu and its button only. The page behind can't scroll, and the clock stops.
- Privacy settings has the Share usage data checkbox. It is greyed out in browsers that ask not to be tracked, and in scripted ones. Local previews say “Usage data isn’t collected here.” instead.
- The header, menu and Explore also work on a page that couldn't load its night.

### Explore: Hall of Fame
- Eleven replays in All, Sequences, Meteors and Showers. Surprise me opens a random one from the current filter. The clock stops while Explore is open. The window keeps one size through every tab, filter and opened row.
- Choosing one opens its place and night, frames every track of the sequence, and plays it at real speed until the last has faded. The shower picks start at a busy moment at 60×.
- “Back to my night” then appears above the date. It and the browser's Back restore the night, place, clock, zoom, speed and play state you left, even after several picks. Back to sky stays in the pick's own night. A pick's place is never saved as yours.
- Sharing one of the sequence's meteors sends the replay's own link, `?replay=…`. Any other meteor on that night shares as usual. A direct link has no Back to my night.
- An unknown `?replay=` shows a message, never another night. If a track has left the archive, the rest still play, with a notice.

### Explore: Upcoming showers
- The next peak comes first: “Peak in 7 days”, “Peak tomorrow” or “Peak today”, the date and time, and the Moon. The others open for their time. Local time ⇄ switches all of it to UTC.
- Days are counted by the calendar in the zone shown. A peak that has passed counts as today's until midnight. On December 27, 2026 the Quadrantids are first: January 3, 2027 at 10:25 PM EST, waning crescent moon.
- Dates come from `locations/peak-times.js`. After the last one it says that new dates aren't available yet.

### Night heading
- The date "December 13–14, 2026" as the main heading, then "Albuquerque, NM".
- Header tags require at least five visible meteors and at least 2% of the visible total. Show up to four, confirmed peaks first, then by count and name. Only the first tag starts visible.
- December 13 and August 12 each show one peak tag without a menu. The Perseids card shows 380 recorded. December 9 shows two more showers and December 15 shows three more. Expand, check the cards and counts, then collapse with a secondary card open. Its details should close. January 22 shows Mostly sporadic without a menu. Select a named meteor excluded from the header and verify its identification remains intact.
- Shower names come from the IAU Meteor Data Center. Use the supplied code when no name is available.

### Time row and timeline
- On computers (961 px or wider, 501 px or taller, with a mouse or trackpad) the timeline, Play, Skip and speeds sit under the sky, the clock is in the sky's lower left, Zoom in its upper left, and "Meteors so far" above the lists. Phones, tablets and smaller windows keep them in the panel. Resizing across that size must keep the clock, speed and playback as they were.
- "Local time · MST" with a clock showing seconds (for example 10:00:00 PM). "Meteors so far" shows the count of meteors up to the clock time, then " / 5,449".
- The bar chart has one bar per 10 minutes, with a proportional final bar when sunrise falls partway through a bin. Bars already played are coral.
- Hovering the chart shows a time label that snaps to the minute. Clicking or dragging jumps there.
- With the chart focused: Left/Right or Down/Up move 1 minute; with Shift, 10 minutes; Page Up/Page Down move 1 hour; Home goes to sunset and End goes to sunrise.
- Round Play/Pause and Skip to next meteor buttons. Speeds: 1×, 10×, 60× (the default) and 300×, one tap each. Playback stops at sunrise. Pressing Play there starts again from sunset.
- The page starts at 10:00 PM, playing at 60x. It starts paused if the device asks for reduced motion.

### Choose a night (calendar)
- Tap the date heading. The dialog has Calendar and Featured nights tabs and a × in one row. Playback freezes while it is open and resumes, in its previous play or pause state, when it closes. The map, the measurement cards and About do the same.
- Days with a replay are plain dates. Days without one (no recordings, or not yet available) are faded and can't be tapped. ✦ marks a shower peak evening and ☄ a night whose brightest meteor reached −4.5 or brighter. A day with both shows ✦. Featured dates have a gold outline.
- Tapping a day previews it (date, marker line, recorded count) without downloading the night. Tap the same day again to deselect it, or Watch this night to open it.
- Month and year pickers and the back arrow stop at December 2018.
- In the map, block data.meteorreplay.com. After the automatic retries, the main button should read “Try again”. Unblock it and press the button: the same place and night should load, with the map where it was.
- Featured nights lists the busiest night of up to six showers, then four fireball awards. A fireball row offers Watch fireball (opens that night and replays the meteor) and Watch full night.
- Escape or × closes it and returns focus to the date heading. After a tap there is no focus ring; after keyboard use there is.

### Skip to next meteor
- The round button beside Play/Pause moves the clock to 0.5 s before the next meteor (never backwards), plays it at 1× for at least 2 s or its duration, then returns to your chosen speed. The camera and selection stay as they were.
- Repeated taps advance to the following meteors. Seeking or picking a speed cancels the temporary 1×. It is disabled once no meteors remain. Try 2018-12-10 (one meteor), 2019-05-10 (none, always disabled) and a busy night.

### Sky
- A round all-sky map: the center is straight up and the rim is the horizon. East is on the left and west on the right (you are looking up). Rings mark 30° and 60° above the horizon, and N, E, S and W are labelled.
- Streaks cross at their real speed whatever the clock speed. Bright streaks linger longer after burning out than faint ones: about 0.6 s at magnitude +3, about 3 s at −3, about 4.4 s at −4.4.
- Click a streak to pick it. A click within 12 px of a streak counts, or 20 px for one still moving or just faded. A streak stays clickable for 1.5 s after it fades.
- Picking a meteor opens it in the player (below). Clicking empty sky does nothing.
- On a computer the sky is as large a square as the window allows, up to a page 1,820 px wide, with room kept below it for the player's bar. It must not change size between the night, a meteor and its orbit, and the Zoom slider must stay clear of the horizon.
- The sky is a card. A moving streak is one smooth shape that thins and dims away from its head, with no steps or blocks along it.
- "Click a streak to explore it." appears in the sky’s top-left corner where space permits. Touch devices say “Tap a streak to explore it.”

- On mobile the sliders and expand icons sit on opposite upper corners of the sky. On desktop both are in the sky’s upper right corner. Check that toggling full screen switches to inward corners and keeps a centered 44px target.

### Recent, Brightest, Longest and Farthest meteors
- Every list shows up to nine rows on computers and five elsewhere. Recent shows the latest events through the current playhead. Each row includes time, shower, direction, elevation, speed and local peak magnitude. Narrow layouts use two lines.
- Brightest ranks the entire night by ascending apparent magnitude even if playback has not reached the event yet. On this night expect −4.4, −4.3, −3.8, −3.5 and −3.3 mag. First is the 5:19:28 AM Geminid. Test on desktop and mobile, including selecting, replaying twice and returning to the previous time. Check collapse and expand.
- Longest ranks the whole night by recorded duration. Expect 4.11, 3.48, 3.22, 2.76 and 2.60 seconds. Check that switching back to Brightest restores magnitude units.
- Farthest ranks the whole night by angular distance across the sky between the first and last points above the horizon, in degrees. The meteor panel shows the same Angular distance beside Path length. On 2023-04-06 the first row is the featured fireball (55.8°). All four tabs must fit on one row at 320 px.
- Select the fourth Longest row (7:21:29 PM), then choose Back to sky. The list, its scroll position and the clock should be as they were, with no row highlighted.
- With the keyboard, open a row with Enter. Focus should move to Play. Escape returns to the matching row or the active list tab if the meteor has left the list.
- At sunset Recent is empty. Brightest and Longest still show all their rows. Switching lists must not change time or pause playback.

### Meteor player
Opens when a meteor is picked from the sky, a trail or any of the four lists. The night stops, the sky closes in on the meteor, and the details take the place of the timeline and lists. From full screen, it leaves full screen first.
- It opens paused with the whole path lit in coral. The round button plays it at real speed. The bar scrubs, and scrubbing pauses. At the end it goes back to the start: the lit path, or the orbit's first frame if Origin is open.
- On the bar, arrow keys move 0.1 s, with Shift 1 s, and Space plays or pauses.
- Back to sky, over the sky's upper left corner, or Escape brings back the night exactly: clock, streaks in flight, speed, play or pause, zoom, list and scroll position. Check after playing, scrubbing, changing tabs and rotating.
- Zooming or panning keeps your view. A double click or double tap frames the meteor again. Tapping the sky never picks another meteor here.
- A link to a meteor, a shower example and a Hall of Fame pick open the player and play by themselves. A Hall of Fame sequence plays all its tracks and shows its total time.
- Opening a comparison card, Share or Explore holds the player still.
- On a phone held upright the sky and the bar stay put and only the details scroll. Held sideways the bar lies over the bottom of the sky.

#### Orbit
- Origin shows the meteoroid's orbit around the Sun. Play follows it and Earth for up to a year or one orbit, slows for the approach, then changes to the sky and plays the meteor. A mark on the bar shows where the sky begins.
- The date and the time left before entry run along the top. They become Final approach in the last hour, then Atmospheric entry.
- Origin opens on the orbit's first frame. Play orbit starts it, as the round button does. While it plays the button becomes Skip to approach, then Skip to meteor.
- About one meteor in nine has no closed orbit, or one too long to date. It says "A full orbit isn’t available for this meteor." and only the meteor plays.
- With reduced motion on, the view doesn't glide or sway, but playing still moves the meteoroid.

### Meteor details
- Title: "Geminid meteor" (or "Sporadic meteor", or "Meteor" when the shower isn't known), with a Share button. Below it, the meteor's own time with seconds, then "Albuquerque, NM".
- The speed in every list is the Entry speed below, rounded to a whole number.
- Four values: Brightness (signed magnitude as seen from Albuquerque, for example "+3.3 mag"), Estimated mass (µg, mg, g or kg), Entry speed (km/s), Duration (s).
- Each of the four values is a button that opens a comparison card with a scale and a plain comparison. Escape, × and a click outside close it and return focus to the value. Missing values can't be opened. The value you pressed keeps the look it has under a mouse pointer until its card closes.
- Share (the arrow icon) sends a link that opens this meteor on this night. Where the browser has a share sheet it opens straight away, and closing it does nothing. Elsewhere a box offers Copy link. Sharing never changes the page's address, clock or zoom, and usage data says only that Share was pressed, never the link or the place.
- For a point picked on the map, Share always opens the box first. It offers a nearby city where the same meteor was visible. Exact point is never chosen for you, even if you chose it last time, and it shows the coordinates the link will contain.
- Overview, Origin and Measurements should be visible immediately on every size, and stay at the top while the details scroll. A new selection starts on Overview. Changing section never stops or changes anything that is playing. Otherwise Overview shows the lit path, Origin the orbit's first frame (the lit path if there is no orbit), and Measurements leaves the view as it is.
- Measurements shows entry angle, altitude start and end, angular distance, path length, average speed, position at peak and magnitude at 100 km.
- Origin shows the shower story and available orbital data. Confirm the Geminids list 3200 Phaethon, the Orionids list Halley and a sporadic event makes no parent claim.
- On Overview and Measurements the footer includes a shower tag that opens the same card as the header's, and "Recorded by N camera(s) in …".
- Missing values show "—" or the row is left out. A meteor with no timing has Play disabled, with an explanation.
- Esc closes things in this order: an open comparison card, then the footer shower card, then the player.

### Display menu
Checkboxes:
- Stars: on by default.
- Moon: off. Its place, phase and tilt are the real ones for the place and time. The disk is larger than life. It has to stay below the horizon when it hasn't risen.
- Shower radiants: off. A ring where the meteors of each shower in the heading appear to come from, if at least three were recorded. Tap a ring for the shower's name; tap elsewhere or press Escape to put it away. A streak right under a ring can't be picked.
- Constellations: off.
- Grid: on, but off when a Hall of Fame replay opens. Back to my night brings back the setting that night had.
- Long exposure: off. Keeps the last 30 minutes of streaks drawn.
- Horizon glow: off.

Under "Experimental", which opens with a tap (both off by default):
- Modeled trains: simulated lingering glows, not recorded.
- Enhanced colors. Start unchecked (Natural). Toggle while paused with long exposure on, then switch back and check that the original colors return.

Shower radiants, Long exposure and each experimental option have an ⓘ button. It shows or hides a short note, and works whether the option is on or off. The Modeled trains note cites Cordonnier et al., 2024, "Not So Fast", with a link. The menu closes on a click outside it or on Esc.

### Zoom and pan
- Mouse wheel or trackpad pinch zooms toward the pointer. A two-finger pinch zooms on touch screens. The Zoom slider zooms toward the middle. The range is 1x to 8x.
- When zoomed in, dragging pans and a click without dragging picks a meteor. Double-click resets the zoom.
- In landscape the canvas fills the available sky pane. The horizon stays circular. At approximately 750 × 402 the canvas should be about 390 × 390 with a 342px horizon diameter. Check with Safari toolbars both visible and hidden.

### Full screen
- With full keyboard navigation enabled, Tab and Shift+Tab must skip controls behind the sky. Exit full screen and check that the timeline and list are reachable again.
- The outward corners icon (Full screen) makes the sky fill the whole window as a rectangle. It also asks the browser for real full screen where allowed; iPhones don't allow it, so there it fills the window only.
- At zoom 1 the whole round sky is centered. Zooming in fills the window edge to edge.
- Touch devices and windows up to 960px wide have a single top toolbar with Play/Pause, time, speed selector, Display (sliders icon) and Exit. Zoom is inside Display. Pinch remains available.
- On computers, Play, Skip, a slim timeline and the speeds run along the bottom edge, the clock is upper left, and Zoom, Display and Exit full screen are upper right. Hovering or focusing the timeline raises the activity bars.
- The bottom controls show for four seconds on entry, then slide away. Moving within 90 px of the bottom, or tabbing to them, brings them back. They leave 2.2 seconds after the pointer does, and stay during a drag or while they have keyboard focus. Moving over the sky doesn't bring them back. With reduced motion they fade without sliding.
- Esc exits full screen when the menu is closed. Picking a meteor also leaves it.

### Browser title and search files
- The plain address https://meteorreplay.com/ keeps the title "Meteor Replay: watch real meteor showers from any night" after loading. A chosen night or place shows its date and place instead. On iPhone and iPad the title is always "Meteor Replay".
- /robots.txt and /sitemap.xml open. The sitemap lists the home page and the replay pages. It has no other nights, because every night's address names the home page as its canonical one.

### Replay pages

- `replays/` holds 19 standalone pages, one per night, fireball or Hall of Fame pick in `replays/pages.json`, such as https://meteorreplay.com/replays/geminids-2026-12-13-albuquerque/. Nothing in the app links to them; they are for sharing and search, and are listed in sitemap.xml.
- They work without JavaScript and send no usage data. Watch this night opens that night in Albuquerque, even if another place was saved. Watch fireball opens the fireball itself, and Watch full night its whole night. Watch replay opens the Hall of Fame pick.
- Never edit the generated `index.html` files. `python3 replays/pages.py check` confirms that pages and numbers match the recorded nights.

### About
- About Meteor Replay in the menu opens a dialog titled "About Meteor Replay".
- It shows a bold first sentence, then "Reading the sky", "Playing back the night" and an "Exploring the sky" table: Inspect a meteor, Explore a meteor, Return to the night, Zoom, Pan, Reset zoom. On narrow phones each table row stacks.
- "How accurate is it?" and "Data & credits" are two separate collapsed sections. Each opens with a click, Enter or Space, and both are collapsed again every time the dialog opens.
- Data & credits links to the Global Meteor Network, d3-celestial and the American Meteor Society.
- It closes with the × button, a click outside it, or Esc. Focus then returns to the menu button.

## Things you can check against numbers

- Counts: "Meteors so far" at sunrise on the default night must read 5,449 / 5,449. At any time it must equal the number of meteors whose time is at or before the clock. That stays true after jumping backwards.
- Timeline: the bar heights are the counts per 10 minutes. They rise through the evening as the Geminid radiant climbs and stay high through the small hours.
- Geminid geometry: Geminid streaks, traced backwards, should point to a radiant near the star Castor in Gemini (about RA 7h28m, Dec +33°). It rises in the northeast in the early evening and is near overhead around 2 AM. Turn on Constellations to see Gemini.
- Star positions: compare the sky with any planetarium (Stellarium, for example) set to Albuquerque, 35.08° N 106.65° W, at the same local time. Bright stars should agree to within about half a degree. The app leaves out atmospheric refraction, so stars near the horizon will sit slightly low.
- Archive: counts in the calendar preview must equal the night's " / N" total. Busiest nights each year are the Geminids (for example 502 in 2019, 2,915 in 2022). Station US0009's brighter-than −4 meteors from September 2021 to March 2023 are left out (faulty brightness), so 2021–2022 have no ☄ markers.
- Speeds: a Geminid's entry speed should be about 33–37 km/s, a Sigma Hydrid about 58 km/s, a Comae Berenicid about 63 km/s.
- Date formatting (the code handles other nights too): "December 13–14, 2026", "January 31–February 1, 2026", "December 31, 2026–January 1, 2027", and a single date for a single-day session. The clock label should read MST in winter and MDT in summer, switching at the US daylight saving dates.

## Regressions to re-test every release

1. Freeze: the sky stopped animating and the controls stopped responding after a while (seen on desktop and phone). The cause was a faint meteor drawn with a negative size. Play a whole night at 300x with all Display options in different combinations. The sky must never freeze, and the browser console must show no errors.
2. Stale files after a publish: the page must load matching files. Each release changes a `?v=` stamp on the script and style links in index.html. After a release, a normal refresh must show the new version, with no half-old page and no console errors.
3. The "Auto" development checkbox must not appear on the live site.
4. Esc order: the Display menu first, then explanations and shower cards, then the selection, then full screen.
5. Phone layout: no sideways scrolling at 320 px or 390 px wide. The sky must not overlap the title.

6. On a phone, swipe vertically over the unzoomed sky outside full screen. The page should scroll. Pinch to zoom, then drag to pan. Swipe through Recent meteors without selecting a row, then tap a row to open it.
7. In portrait the header, sky, timeline and play controls should fit the first screen with the default tags collapsed. Zoom is in Display. Check a 390 × 664 portrait and 740 × 360 landscape viewport. Let playback end naturally and verify the clock stops at the selected sunrise time.
8. In landscape at 844 × 390, play the 12:17:24 AM Geminid from full screen. The whole streak should appear to the left of the details. Rotate while it plays, repeat, and check Back to sky.
9. At 740 × 360 in full screen, expand both Display help notes. Scroll within the menu and tap Enhanced colors. When paused, Display toggles should still redraw the sky.

10. In iPhone Safari during playback, tap Full screen and Exit repeatedly in portrait and landscape. Each tap should toggle once. Repeat with Display and Play/Pause. Test taps on the sliders icon itself. Drag off a button, scroll, or pinch and check there is no accidental action. Verify keyboard activation and VoiceOver double-tap separately.

11. On a phone, open a meteor from far down the list. The player should start at the top with the header showing, only the details should scroll, and Back to sky should return to the same row.
12. Drag the timeline from playing and paused states. The clock should pause under the finger, with a floating minute label, then resume only if previously playing and before dawn. Hour crossings can vibrate on supporting devices unless reduced motion is enabled.
13. After three seconds in mobile full screen only the clock should remain (Exit hides too). Tap empty sky to recover controls. Opening Display keeps it visible. Check pinch, panning, zoom badge reset and double-tap reset. A meteor tap should still select the event.

14. Block stars.js, space.js, night.js and sky.js one at a time on a cold load. Each should show a connection message instead of staying on the loading screen. Unblock and refresh to recover the requested night.

## Known limits

- Albuquerque only. December 2018 onward; 40 early evenings have no recordings anywhere in GMN, and the newest night lags real time by two to three days.
- Brightness, mass and orbit come from the network's measurements and estimates. Mass in particular is a rough estimate from the light given off.
- Detailed shower facts are limited to four December showers.
- Modeled trains are statistical, not observed.
- No refraction is applied to stars or meteors.
- In a background tab or a hidden window, browsers slow animation down a lot. Test with the page visible.

## Suggested test matrix

- Browsers: Safari (macOS and iOS), Chrome (desktop and Android), Firefox, Edge.
- Widths: 320 px, 390 px, a tablet (768 px), and a desktop (1280 px or wider). Also a phone held sideways (for example 844 × 390).
- Input: mouse, trackpad (pinch), touch (tap, drag, pinch), keyboard only (Tab, Enter, Space, Esc, arrows).
- Settings: reduced motion on and off; each Display option; full screen on and off; zoomed and not zoomed.

## Bug report template

```
Title: one line saying what went wrong

Steps:
1.
2.
3.

What happened:
What I expected:

Clock time shown in the app:
Night (date in the address bar):
Playback speed (1× / 10× / 60× / 300×) and playing or paused:
Display options on:
Zoomed? Full screen?
Meteor picked (its time and shower, if any):

Device and OS:
Browser and version:
Window size or phone model:
Console errors (if you can see them):
Screenshot or screen recording:
```

### Mobile scrolling regression

On iPhone Safari, run at 300× during a busy period. In portrait and landscape, swipe starting on a Recent row and let the scroll coast. Rows should hold still within the list, then catch up after scrolling stops. Playback should continue. Tap a row and verify the selected time matches. Repeat with Brightest. In landscape the sky should stay fixed as the controls scroll, with no flashes. Rotate back and check full screen and exit.

### Consistency review before handoff

- Compare additions with the closest established example. Check the normal flow, alternate entry points, wording, typography, spacing, interaction states, dismissal and focus return. Inspect rendered examples on desktop, portrait and short landscape before requesting design feedback.
- For shower cards, use Geminids as the reference. Compare the header tag and the meteor inspector’s shower chip for each observed shower. On phones expand the inspector first. Verify matching title, status, Active, Peak, Speed, Tonight, explanatory note and visual styling. Check the narrowest screen for wrapping.
- August 12 should show Perseids, At peak tonight, Jul 17 – Aug 24, Aug 13, 59 km/s and 380 recorded on this snapshot. Minor streams may show approximate values or “Not listed” where unsourced. Confirm that selecting a different meteor does not leave a previous shower’s details visible.
- Read each shower description as a standalone description of the whole stream. Check a shower with just one detection. Never substitute a meteor’s time, direction, brightness or entry speed for a shower fact. If no reliable description exists, omit that paragraph.


### iPhone Home Screen check

On iPhone or iPad Safari, open Add to Home Screen at the bottom of the page. Check dismissal with ×, Got it, Escape and the backdrop. From a dated night, open Share and select Add to Home Screen. Confirm the original Orbit icon and the default name “Meteor Replay”. Install as a web app and launch from the Home Screen. Check that Safari’s toolbars and the install option are gone. Check the notch and home indicator in both orientations. Enter and exit full screen, open a meteor and switch sections. Repeat in a normal browser tab where the browser may keep its toolbars.


### Shower examples

- On Oct 24, 2025, pause and note the clock. Open Southern Taurids, then watch the 2.93-second example from Oct 23. Return should restore Oct 24, its exact time, zoom, playback rate and pause state, with the meteor deselected. Check browser Back and closing during playback too.
- Try the Perseids on Aug 12, 2024 while playing. Return should resume from the saved instant. On Dec 13, 2026 the Geminid example is on the same night. Replay twice and return during the zoom.
- Verify the header and inspector shower buttons agree. Shared direct meteor URLs should work independently of browser history. When updating the archive, verify the 16 SHOWER_EXAMPLES IDs, shower assignments and durations still match.
