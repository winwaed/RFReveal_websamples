# rfreveal-map

rfreveal-map is the web demo for [RF Reveal](https://rfreveal.com/), and
consists of a single HTML page that displays your towers on a Google map and
queries the RF Reveal service. This is intended as a demonstration
application, but can also be used as an interactive front end. It is
published under the BSD 3-Clause License, so you are free to modify it to
meet your own needs (or you can hire us to customize it!).

Pick a tool in the bar at the bottom and click the map: **Patch** draws
the coverage around the click over the imagery, **Link budget** gives
the signal from each tower to that point with a **path profile** per tower,
and **Buildings** colors every footprint in an area by its coverage. There
is no build step or npm: only plain HTML, CSS and ES modules with one
vendored library (geotiff.js), the bundled fonts, and two data files that
you can replace with your own. The layout adapts to phones.

The page is open source under the BSD 3-Clause License. The RF Reveal
service it talks to is commercial software that runs in Docker on your
own machine with the elevation data that you licensed; "RF Reveal" is a
product name the license does not grant. Everything the demo shows is
computed by the service: the page only draws it.

- **[Try it](#try-it)**: run the page against a service in a few minutes.
- **[Run it for real](#run-it-for-real)**: your towers, your footprints,
  your network.
- **[Customize it](#customize-it)**: change the page or build your own
  client on the same requests.
- **[What the page does](#what-the-page-does)**: every control, mode and
  figure.
- **[Changelog](#changelog)**.

## Try it

First you will need the RF Reveal service running with an elevation dataset
(Docker is the only prerequisite; your delivery README has the `docker
run` line), a Google Maps JavaScript API key of your own, and any static
file server (Python 3 is enough).

1. **Start the RF Reveal service, allowing this page's origin.** The
   service sends
   no CORS headers unless asked, and a browser blocks the page's requests
   without them:

   ```bash
   docker run --rm -p 127.0.0.1:8080:8080 \
     -e RFREVEAL_CORS_ORIGIN=http://localhost:8000 \
     -v /path/to/your/elevation:/data/elevation:ro \
     -v /path/to/your/license.json:/data/license.json:ro \
     rfreveald:<version>
   ```

   RFREVEAL_CORS_ORIGIN allows calls from the specified origin. This allows
   rfreveal-map (localhost, port 8000) to access RF Reveal's webservice.

2. **Add your Google Maps key.** `config.js` is committed with an empty
   key. Put your Google Maps key in `config.local.js`, which `.gitignore`
   keeps out of
   version control and which overrides `config.js`:

   ```bash
   cat > config.local.js <<'EOF'
   Object.assign(window.RFREVEAL_CONFIG, { googleMapsApiKey: "YOUR_KEY" });
   EOF
   ```

   The map is Google's, not part of this project: whoever deploys the
   page needs their own key from the Google Cloud console and accepts the
   [Google Maps Platform Terms of Service](https://cloud.google.com/maps-platform/terms)
   and its billing (the Maps JavaScript API has a free monthly allowance;
   restrict the key to your site's address).

3. **Set towers.json** This specifies your tower and AP information.
   The sample gives four towers in the Wichita Falls (Texas) area.
   See below for more information.

4. **Serve the directory and open it.** The page contains ES modules, so it
   must come from an `http://` URL, not `file://`:

   ```bash
   python3 tools/serve.py 8000       # then http://localhost:8000/
   ```

   `tools/serve.py` is Python's `http.server` with `Cache-Control:
   no-store`, so a plain reload always fetches the current scripts; a
   bare `python3 -m http.server 8000` works too. Any other port works as
   long as `RFREVEAL_CORS_ORIGIN` names it.

4. **Look around.** The sample `towers.json` holds four fictional sites in
   Wichita Falls, Texas. The map will be shaded outside your elevation data.
   With the sample towers over your own dataset you will see only the
   shading: replace them with your own (next section). Then:

   - **Patch** (P): click the map for a coverage patch at that point
     from the towers that are on, with its figures in a card at the
     upper left.
   - **Link budget** (L), or a right click with any tool: the signal from
     every tower to that point, with a **Profile** link per tower that
     opens the path profile.
   - **Buildings** (B): **Evaluate** every footprint around the towers,
     or inside a window you draw, colored by coverage.
   - **Debug** (top bar): the requests sent, the replies, and the two
     files to attach to a support message.

## Run it for real

### Your towers

`towers.json` is fetched at the start, so the towers can be changed without
touching any of the scripts (`config.js` can point `towersUrl` at another file). It specifies the `units` (`"metric"` or `"imperial"`) for towers information.
The units can be different to the display units in `config.js`.
The units cover the ranges, `apclearance`, and heights.

The `towers.json` file also specifies the map center, `radio_defaults`
defaults for each radio), and the actual tower definitions:

```json
{
  "units" : "metric",
  "map_center": { "lat": 33.9137, "lon": -98.4934 },
  "radio_defaults": { "antenna": "cn-450-micropop-sector-antenna-5g", "frequency_ghz": 5.8,
                      "tilt_deg": -2, "tx_power_dbm": 18, "apclearance": 30, "range": 20 },
  "towers": [
    { "id": "chase", "name": "Chase", "lat": 33.8664, "lon": -98.53435, "height_rooftop": 6,
      "radios": [ { "azimuth_deg": 45, "name": "NE sector" }, { "azimuth_deg": 135, "name": "SE sector" } ] }
  ]
}
```

Each tower has `id`, `name`, `lat`, `lon`, a mount (`height` above the
ground, or `height_rooftop` above the surface for a radio on a roof,
inherited by its radios unless a radio gives its own) and its radios,
each at least an `azimuth_deg`. Any other field is passed to the service
as written, so a radio can carry its own `antenna`, `frequency_mhz`,
`rx_gain_dbi`, `foliage_tuning` and so on; radio ids default to
`<tower id>-<azimuth>`. The shape is documented at the top of
`towers.js`, which validates the file and names the entry at fault. Two
lessons from the sample: a tower whose coordinates are on a roof wants
`height_rooftop`, since a `height` above the ground of less than the
building's height puts the antennas inside it; and `apclearance` of
30 m (the service default is 10 m) keeps the roof or mast the AP stands
on from blocking it. The 5.8 GHz sample radios reach the service's 20 km
maximum; the 60 GHz pair (a Cambium V5000) reaches 2 km, because oxygen
absorption alone costs about 15 dB/km there.

### Your building footprints

The Buildings mode needs `buildings.json`, a compact file of footprints
(`config.js` can point `buildingsUrl` elsewhere). The demo does not ship
with one, but you can use `tools/fetch-buildings.py` to create a file from
the **Microsoft Global ML Building Footprints** release (Open Database
License). This fetches all building footprints within your elevation extents.
It can also optionally download OpenStreetMap footprints.

This script only requires the standard Python library. Run it with `python3 -I` since it downloads data:

```bash
python3 -I tools/fetch-buildings.py /path/to/raw towers.json buildings.json \
    --extent http://localhost:8080            # reads GET /api/v1/extent from the service
# optional: --osm osm-buildings.json  (names from an OpenStreetMap file, below)
# alternative: --distance-km 6       (footprints within 6 km of the towers instead)
```

The release is tiled by Bing quadkey; the tool downloads the index and
the tiles covering the extent into `/path/to/raw` (reused when present)
and writes an array of `{ id, building, rings, height_m?, name?, levels? }`
with six-decimal `[lon, lat]` positions, the first ring the outer one and
the rest holes. As a guide, the whole 3,240 km² Wichita Falls extent gives
76,759 footprints (17 MB), which the page loads in about a second.

Both Microsoft Buildings and OpenStreetMaps are licensed under the ODbL,
which requires their credit where the
map is shown: the page carries it (see **Credits** below). If you use a
different source, change the credit.

### Serving it to your team

The page consists of static files: put the directory on any web server and set
`apiBase` in `config.local.js` to where the service is reachable. The
service itself has no authentication or TLS; reach it on your internal
network or through a reverse proxy that adds both (the deployment guide
in the RF Reveal documentation has a complete example), and give the
proxy's origin to `RFREVEAL_CORS_ORIGIN`. Keep `config.local.js` out of
version control: it holds your key.

### Credits

Two data credits must appear where the map is shown: the footprints
(Microsoft, with names © OpenStreetMap contributors, both ODbL) and the
elevation (USGS 3DEP LiDAR processed by Winwaed Software Technology LLC).
A one-line credit sits at the foot of the key at the lower left (on a
phone, under the tools), and its **About** link opens a dialog with the
full credits and links, the demo's license, and the service's version
and dataset read from `GET /api/v1/health`. If you replace the
footprints or the elevation data, change the credit lines (`.credit`
and `.dock-credit`) and the dialog in `index.html`.

## Customize it

### Layout of the code

Every module except `app.js` contains pure functions, testable in Node without
a browser; `app.js` holds the page state and the Google Maps calls.

- `index.html`, `styles.css`: the page, the About dialog, the import map
  that pins every module URL to the sample version; the phone layout is
  the `max-width: 640px` section at the end of `styles.css`.
- `app.js`: loads the Maps API, places the markers, wires the controls,
  draws patches, footprints, point lines and the profile drawer, runs the
  batch loop and the Debug pane.
- `patch.js`: the patch request, `fetchJSON` (used by
  every request, with a `trace` callback for the Debug pane), the
  GeoTIFF decode and the raster painting (negated dBm bytes, 255
  transparent, NLOS pixels hatched), the path flags.
- `building.js`: loading and checking `buildings.json`, selection by
  radius or window, batching by 200 m squares along a Hilbert curve, the
  request, the colors, the per-tower best radios.
- `point.js`, `profile.js`, `extent.js`: the right-click query, the path
  profile chart (SVG as a string, scales, zoom arithmetic) and the
  dataset mask, each with its request builder.
- `debug.js`: pretty printing, coloring and the summary of an exchange,
  and the list of recent exchanges.
- `towers.js`: reads and validates `towers.json`.
- `config.js` and `config.local.js`: settings (below).
- `tools/`: the footprint scripts and `serve.py`. `test/`: Node tests.
- `vendor/`: geotiff.js 2.1.3 with its MIT license, and the fonts (IBM
  Plex Sans, IBM Plex Mono, Bricolage Grotesque; latin subsets, SIL Open
  Font License) in `vendor/fonts`. `favicon.svg`: the tab icon.

`node --test` (Node 20 or newer, in this directory) runs the tests; the
raster test talks to a service at `RFREVEALD_URL` (default
`http://127.0.0.1:8080`) when one is reachable and is skipped otherwise.
When you change a module, bump the sample version so browsers never mix
old and new modules: in `index.html` (the stylesheet link, the import
map, the script tag and the About dialog) and `SAMPLE_VERSION` in
`app.js`. Reload with the cache bypassed (Ctrl+Shift+R) after an update.

### Settings (`config.js`)

| Setting | Meaning |
|---|---|
| `googleMapsApiKey` | Your key; put it in `config.local.js`. |
| `apiBase` | Where the service listens (default `http://localhost:8080`). |
| `towersUrl`, `buildingsUrl` | The data files. |
| `units` | `"imperial"` (feet and miles, the service's default) or `"metric"` (meters and kilometers): the units of the panel's fields, every request and every figure shown. The towers file declares its own units and is converted. |
| `signalColors` | The signal colors the page starts with: `"auto"` (the default: rainbow on the satellite imagery, viridis on the street map), `"rainbow"` (red weak to green strong), `"viridis"` or `"magma"` (both readable with any color vision). The selector in the key changes them. |
| `reverseSignalColors` | `true` draws red as the strongest signal and green as the weakest, for people used to tools that draw it that way, in every palette and the coverage ramp. |
| `apiKey` | For a service behind a gateway that asks for an access key, such as a hosted demo: sent as `Authorization: Bearer KEY` with every request. The page also takes a key from its own address (`?key=...`), keeps it for the browser tab only, and removes it from the address bar. Empty for a local service. |
| `unreachableMessage` | What the page says when the service does not answer, instead of how to start a local one (for example "the demo is asleep"). |
| `maxBuildings` | At most this many buildings in one Buildings run; `0` (the default) is no limit. |
| `showDiagnostics` | `false` hides the Diagnostics report button, for a service whose gateway does not serve that route. |

A hosted copy of the page sets `apiBase` to its gateway, `unreachableMessage`
and `maxBuildings`, and `showDiagnostics: false`; the key arrives in the
link (`?key=...`). The page sends only its origin as the referrer to other
sites, so a key in its address never leaves it, while a Google Maps key
restricted to the site still works. Needs rfreveald 0.18.0 or later behind
the gateway.

### Building your own client

The page is a worked example of the four requests: `POST /api/v1/patch`,
`/building`, `/point` and `/profile`, plus `GET /api/v1/extent` and
`/health`. Each request builder is a pure function you can lift
(`buildPatchRequest`, `buildBuildingRequest`, ...), and the Debug pane
shows the exact JSON sent and received, which is the quickest way to
learn the shapes. The API references are in the RF Reveal documentation.
Points worth copying: send building batches as compact blocks of
neighbors (the service clusters each batch in one projection zone);
hold one profile reply at the most bins the service gives and redraw
views from it, asking again only when a view needs finer bins; draw the
patch raster as a `GroundOverlay` straight from the service's Web
Mercator GeoTIFF, which needs no reprojection on a Google map.

## What the page does

### The screen

The bar at the top shows the dataset the service serves (the light is
green once it answers), the **Satellite**/**Map** switch and the
**Debug** button. The panel at the right holds the **Towers** list
(switch towers and radios on or off), the **Receiver** heights and the
threshold, the **Propagation** switches and **More settings**. The key at
the lower left shows the signal colors with a palette selector, and the
tools sit in the bar at the bottom: **Patch** (P), **Link budget** (L),
**Buildings** (B), and the trash button, which clears the map.

### Patches

With the **Patch** tool, a click queries the towers that are on for a
patch centered on the click point. The patch RSL is drawn over the map
with a white circle at the patch radius, in the palette of the key, from
the threshold (weakest) to −45 dBm (strongest). Hatching shows an NLOS
(non-line-of-sight) connection. A card at the upper left gives the share
of cells covered and by which tower, the strongest signal on a meter,
the path types and the cell counts, with every figure under **Details**.
The trash button clears every patch.

Water cells are transparent, and so are tree cells (vegetation over 1 m,
where no receiver can be mounted) unless the receiver above ground is
reachable under the canopy by a non-line-of-sight path. The card counts
the cells marked as trees.

**Settings** apply to every tool. *Above ground* and *Above rooftop* are
the two candidate heights of a patch (a pole and a roof-mounted
receiver); *Threshold* is the weakest signal that counts as coverage.
*Line of sight* and *Diffraction + vegetation* choose which path types
count (`enable_los`, `enable_nlos`; the page refuses to have both off). With
NLOS on, a cell without line of sight gets the service's estimate of the
diffraction loss over the surface and the vegetation loss through
canopy, and the raster's second band marks it: NLOS pixels are drawn
with a diagonal hatch. *Vegetation growth* (default 0, up to 30 m either
way) is added to the height of every vegetation cell, to show what the
trees grown since the LiDAR survey (or, negative, cut back since) do to
coverage; trees are never cut below the ground, the tower's own cell is
left as surveyed, and growth can turn low vegetation into tree cells
(`veg_growth`, rfreveald 0.17.0 or later; the field is sent only when it
is not 0). *Vegetation density* sets how much signal each meter of
canopy costs on a non-line-of-sight path: **Low** (half: sparse stands,
trees out of leaf), **Medium** (the default) or **High** (twice: dense
stands in full leaf) (`veg_density`, rfreveald 0.18.0 or later; sent
only when Low or High). Under **More settings**, *Receiver clearance* (1
to 20 m, default 3) is how far around the receiver the surface is
ignored, so a roof edge beside it does not block it; *Atmosphere* adds
nothing (**None**), or the ITU gas and rain losses for the rain rate
exceeded 95 % (**Dry**) or 5 % (**Wet**) of rainy time at each tower,
for radios at 26 GHz and above (rfreveald 0.19.0 or later; below that
the losses are negligible and the service leaves them out);
**Reset to defaults** puts every setting back. Radios above the
service's 26 GHz NLOS ceiling (the 60 GHz sample pair) are evaluated
line of sight only.

### Buildings

The **Buildings** tool evaluates footprints instead of patches. Its
controls sit in a bar above the tools. **Around towers** selects every
footprint whose center is within the radius (default 1000 m) of a tower
that is on; **Drawn window** selects those inside a window you draw. To
draw, press **Draw window** and drag with the left mouse button, or hold
**Shift** and drag at any time; the drag lands on a transparent layer
laid over the map only while a drag is wanted, so panning, wheel zoom
and the right-click query are untouched otherwise. **Esc** cancels a
drag, a new window replaces the old, **Remove** takes it off. The bar
says how many buildings the selection holds, and the **Evaluate** button
carries the number.

**Evaluate** draws the selection as amber outlines and sends it in
batches of 300 neighbors, one request at a time, with a progress bar and
the batch count. As each reply arrives the buildings fill: by the
percentage of their 1 m cells with a signal at or above the threshold
from any radio (**Coverage**: gray 0 %, then the palette up to 100 %),
or by the third-strongest cell's signal in the palette (**Signal**). The
receiver is the *above rooftop* height at every cell, since on a
footprint the surface is the roof. Tree cells over a roof count against
the coverage, never for it. **Stop** ends the run after the current
batch; the trash button removes the footprints and keeps the window.
Clicking a building outlines it in white and shows its figures in the
card at the upper left: the roof coverage and the third-strongest cell,
the best radio, the cells and those under trees, with every tower and
radio under **Details**. A building a tower that is on stands in hosts
an access point: the service skips it and it stays dark gray.

### Link budget

With the **Link budget** tool, a click (or a right click with any tool)
asks for the link budget from every radio of the towers that are on to
a receiver at that point, at the *above ground* and *above rooftop*
heights (*above rooftop* only with the Buildings tool). A line is drawn
to each tower, colored by its best signal: solid for line of sight,
dashed for NLOS, gray dotted when nothing reaches the point. A card
beside the point gives the ground and surface heights and the threshold,
then one row per tower, strongest first: its best radio, the distance
and the bearing from the point to the tower (to aim a subscriber
antenna), a bar for the signal on a scale from −110 to −40 dBm with a
white line at the threshold (gray when the signal is below it), the
level and the path type. **Every radio** lists every radio with its
off-axis and elevation angles. The card drags out of the way by its
title and keeps its screen offset at every zoom; its close button, or
the next query, removes everything.

### Path profile

Every row of the link budget card has a **Profile** link. It opens a
drawer along the bottom of the screen with the path from that radio to
the point, and marks that tower's row and line in amber. The header
gives the radio, the level, the path type with its excess loss, the
distance, frequency, k-factor and receiver height. The chart shows the
ground in brown and the buildings above it in gray (green where a bin is
mostly vegetation), lifted by the Earth bulge so the radio line is
straight; the first Fresnel zone as an amber band with the 0.6 F1
boundary dashed; both antennas on their masts; the AP and receiver
clearance zones; the tightest sample as an amber dot with its Fresnel
clearance; and on an NLOS path the Bullington construction in red (the
obstacle samples seen from each end, the tangents, the equivalent knife
edge with its `v`). The legend under the chart names the colors and
gives the tightest clearance and the losses (the full caption is their
tooltip); the pointer, or a finger, reads out the bin under it. The
toolbar zooms and pans and **Fit** shows the whole path; the wheel zooms
about the pointer, dragging pans, a double click shows the whole path.
The drawer's top edge drags to resize it.

### Elevation extent

At start the page asks `GET /api/v1/extent` for the area the service's
dataset covers and shades the map outside it (islands cut out, holes
shaded again). The mask is not clickable, so a click outside still
reaches the map and gets the service's `unprocessable` answer. The hint
line names the dataset, its area and tile count.

### Debug pane

The **Debug** button opens a pane down the left side with the requests
the page sent and the service's replies. The list at its top holds the
last 20 exchanges (time, route, status, time taken); the newest is
shown unless you pick an older one. Under it are the HTTP status, the
time, the bytes sent and received, and the service's request id with a
**Copy** button. **Sent** and **Received** show the JSON, pretty printed
and colored; long strings (i.e. the base64 GeoTIFF) are shortened
unless you switch that off, and **Copy** puts the full JSON on the
clipboard. **Save request + reply** writes the exchange shown as
`rfreveal-request-<request id>.json`; **Diagnostics report** downloads
the service's `GET /api/v1/diagnostics` zip. Both can be included in
support requests.

### Phones

Under 640 px wide the page rearranges itself: a slim top bar with a
**Setup** button that opens the panel full screen (with the basemap
switch, the **Debug** button and the key), the tools along the bottom
with the credits, and the results as sheets above the tools, one at a
time. The profile takes most of the screen while it is open. Pinch to
zoom; the Link budget tool replaces the right click.

### Credits and About

The **About** link in the credit line opens the About dialog: the demo
and its license, the service's version and dataset, and the data credits
with links (Credits, above).

## Changelog

Entries start with the first release of RF Reveal. The sample version is
shown in the About dialog and in every module URL.

## Notes

A pixel of the raster is one ground meter; at Wichita Falls' latitude
that is 1.2 projected meters, and the service's grid is centered on the
clicked point. The service returns the raster in Web Mercator
(EPSG:3857), the projection Google Maps draws in, so the overlay needs
no reprojection. Vector shapes (circles, lines, the window) draw above
every ground overlay, so a later patch never hides an earlier circle.
