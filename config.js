// Settings for the rfreveal-map demo, read by index.html.
//
// GOOGLE MAPS KEY: the demo needs your own Google Maps JavaScript API key.
// Either put it in googleMapsApiKey below, or (recommended if you use git)
// put it in config.local.js, which .gitignore keeps out of version control:
//
//   Object.assign(window.RFREVEAL_CONFIG, { googleMapsApiKey: "YOUR_KEY" });
//
// Never commit a real key. Get one at
// https://developers.google.com/maps/documentation/javascript/get-api-key
// and restrict it to your site's address.
window.RFREVEAL_CONFIG = {
  // Google Maps JavaScript API key: put your own key between the quotes.
  googleMapsApiKey: "",
  // Where the RF Reveal service listens. It must allow this page's origin:
  // run rfreveald with -cors-origin http://localhost:8000 (or the RFREVEAL_CORS_ORIGIN
  // environment variable in Docker).
  apiBase: "http://localhost:8080",
  // The tower file (see towers.js for its shape). Default: towers.json.
  towersUrl: "towers.json",
  // The building footprints (see building.js for the shape, tools/ for how
  // to make the file from OpenStreetMap). Default: buildings.json.
  buildingsUrl: "buildings.json",
  // Length units of the page and of every request it sends: "imperial"
  // (feet and miles, the service's default) or "metric" (meters and
  // kilometers). The panel's fields, the popups, the point card and the
  // profile follow it; the towers file says its own units (towers.json is
  // metric) and is converted.
  units: "imperial",
  // The signal (RSL) colors: "auto" (the default) follows the basemap,
  // "rainbow" (red weak to green strong) on the satellite imagery and
  // "viridis" (dark purple to yellow) on the street map, until a palette
  // is picked in the key; "rainbow", "viridis" or "magma" (deep purple to
  // pale yellow) use that palette throughout. Viridis and magma read the
  // same with any color vision. Applies to the patch raster, the
  // buildings, the link budget lines and the key.
  signalColors: "auto",
  // Reverse the signal (RSL) color scale. Off (false, the default): green
  // is the strongest signal and red the weakest, at the threshold. On
  // (true): red is the strongest and green the weakest, the order cnHeat
  // uses, so its maps and these read alike. Applies to the patch raster,
  // the building fill when colored by signal, the point lines and the
  // key, and the building coverage ramp, which flips with it.
  reverseSignalColors: false,
  // For a service behind a gateway that asks for an access key (the hosted
  // demo, docs in the README). The page sends the key as
  // "Authorization: Bearer KEY". It also takes a key from its own address
  // (?key=...), keeps it for the browser tab, and removes it from the
  // address bar. Leave empty for a local service.
  apiKey: "",
  // Text shown when the service cannot be reached, instead of the
  // instructions for a local service; a hosted demo says it is asleep and
  // how to wake it. HTML is not interpreted.
  unreachableMessage: "",
  // At most this many buildings in one Buildings run (0: no limit). A
  // hosted demo keeps runs short.
  maxBuildings: 0,
  // Show the Diagnostics report button (the service's diagnostics route).
  // A hosted demo's gateway does not serve it.
  showDiagnostics: true,
};
