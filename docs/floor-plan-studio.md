# Floor Plan Studio

`#/studio` in Tower. Draw a venue's floors over a map, check them, and export **OGC IMDF 1.0.0** and **Kova cell JSON**. It is a browser tool: no table, function, migration or upload. Drafts live in `localStorage`; exports are downloads. Nothing in it publishes to R2 or kovamaps.com.

| File | What it does |
| --- | --- |
| `js/pages/studio.js` | The venue picker and the editor: state, commands, files, autosave |
| `js/studio/panels.js` | The side panels as `html` markup |
| `js/studio/map.js` | Raster tiles under an SVG; select, move, corner and draw tools; snapping |
| `js/studio/look.js` | How the preview draws each kind: fill, gate pill, badge, name |
| `js/studio/model.js` | The document, categories, licenses, floors, undo, reading saved drafts |
| `js/studio/cells.js` | Kova cell JSON in and out |
| `js/studio/imdf.js` | IMDF in and out |
| `js/studio/validate.js` | Checks on the drawing, its sources and the IMDF records |
| `js/studio/geo.js`, `zip.js`, `imdf-categories.js` | Geometry, ZIP, the spec's category lists |

Tests: `tests/studio.test.mjs` (data rules, no dependencies) and `tests/studio-page.test.mjs` (the page in jsdom).

## Document

A draft is `{ venue, floors, features, sources, base, removed, extra }`. A feature is one of `outline` (a building), `unit` (a room or area), `place` (a point), `connector` (elevator, escalator, stairs) or `line` (path, wall), with a category, name, number, a list of floors and a source. `base` holds the text of the published cells it started from, `removed` the published elements it deletes, and `extra` the IMDF records Studio cannot edit.

**Floors** have three separate labels, because the consumers differ:

| Field | Used by | Example |
| --- | --- | --- |
| Sign (`short`) | IMDF `short_name`, cell `level:ref` | `3A` |
| Number (`level`) | cell `level`; how the apps sort *and label* floors | `3.5` |
| Order (`ordinal`) | IMDF `ordinal`, a whole number | `4` |

The iOS and web apps do not read `level:ref` yet, so floor 3A shows as "3.5" in them. Studio says so in the checks.

## Preview

**Preview** (top bar) draws the floor as the Kova apps' dark indoor maps do. It is the same document and the same tools with other colors, always dark, without the basemap. Colors are the `--p-*` tokens on `.smap[data-look=preview]` in `styles.css`; `look.js` says which kind gets which.

| Shown as | What |
| --- | --- |
| Light concourse `#8a97b2` | Corridors, open areas, gate areas, baggage claim |
| Room `#5e6c88`, thin pale edge | Terminals and every other room |
| Service `#4b5465`, strip `#2e3441` | Restricted areas; under 3 m wide on average, a strip |
| Purple `#855faf`, rose `#a77b94` | Restrooms; security checkpoints |
| Yellow pill | Gates, with their number |
| Round badge | Everything else with a category. Without room for it, or zoomed out, a small dot |

A terminal nobody drew corridors in is one flat `#5e6c88`: the published cells hold few of them. Names go to the right of a badge and are left out where they would cover something. Roads are not drawn, because Studio has no road data. North is always up, so the compass only says so.

## Sources and licenses

Every feature names a source with a license and an attribution; exports are blocked without them. The built-in OpenStreetMap source cannot be edited, because published map data relies on it. Accepted licenses are the list in `model.js` (ODbL, CC0, CC BY, CDLA, PDDL, US public domain, Kova's own survey, written venue permission). A source that names Apple, Google, Mapbox or another commercial map is refused whatever license it claims. That holds for any copy of an element in any cell, until it is deleted, drawn from another source, or vouched for with the button beside the issue; elements Studio cannot edit, or cannot edit in every cell, get a warning, and an IMDF file with such a source is not opened. A cell that says only `source=Google Maps` is refused too; any other bare `source` tag on a published element is an OpenStreetMap mapper's note and is left alone. An IMDF file, or a cell file opened from disk that does not say it is OpenStreetMap data, has to have its source filled in. This is a check on what people *write*: it cannot see what someone traced. The only basemaps are OpenStreetMap and USGS imagery. Choosing USGS makes it the default source for new drawings; the two stay together after undo and when a draft is opened again.

IMDF carries this in the extension member; cell files carry `source`, `source:license`, `source:attribution`, `source:url`, `source:date` and `source:note` tags on drawn elements.

## Kova cells

"Load published map" reads `https://kovamaps.com/indoor/indoor_<row>_<col>.json`. The apps' source of truth is `tiles.kovamaps.com/indoor/v1/` (R2), which sends no CORS header for Tower; if the two differ, open the R2 files with "Open files" instead.

Publishing a cell replaces the whole file, so:

- a cell nobody edited comes back byte for byte;
- an edit changes only the tags Studio owns, in each cell's own copy of the element (neighbouring cells hold copies that differ);
- where neighbouring cells' copies disagree, the one in the element's own cell counts; loading it later updates what you have not edited and keeps what you have;
- whole numbers too long for JavaScript (63-bit ids, member references) are carried as text;
- export is blocked until every cell the plan reaches has been loaded, and asks first if a published cell changed since;
- making something another kind drops only the tags that named the old kind; who may enter (`access`), descriptions and the rest stay, except where `access` is what tells a restricted area from a public one;
- an edit is read back from every copy it was made in, and written with all of Studio's tags if a copy's own tags would change its meaning (floors kept in `repeat_on`, say); if nothing works, the export is blocked;
- elements Studio cannot read (no tags, an id that is not a whole number) stay word for word, and two different copies of one cell in the same set of files are refused;
- tags that say where one part came from (`source:geometry`, `name:source`, `attribution`) count as sources when they name a commercial map; choosing another source takes them out of every copy, and nothing else does: not a new name, nor copying the feature. A copy, or a floor area made from an outline, remembers the published element its shape is `from`, so a cell loaded later counts for it too. A source nobody chose always follows what the loaded cells say, the element's own cell first, also after a trip through IMDF; choosing or vouching for a source, or changing its details, makes it stay;
- a floor's sign read from one element is not written onto the others: `level:ref` changes only when you change the sign or the element's floors;
- element ids in other files (IMDF, `--single` output) stand for a published element only when that would change nothing in it, or when a Studio IMDF file says it was made from it; otherwise both are kept;
- a line that ends where it begins reads as an area, so the drawing tool keeps it as two lines and the export is blocked for any other;
- new floor numbers and signs, and removed floors, follow each copy's own floors, also where only a neighbouring copy is on that floor; cells loaded later mean a floor by its published number, and leave out the floors that were removed (what stood only there is counted and removed too). The order cells are loaded in does not change what is exported to cells. Two notes: something set back to what Studio showed counts as not changed, and after floors were removed the IMDF `ordinal`s may have a gap in one order and not in another;
- a published way that becomes a different element type (a room given a hole) gets an id of its own;
- a new element gets a negative id made from its Studio ID, so exporting twice gives the same file.

An element belongs to every cell whose box, widened by 0.002°, its bounding box touches, as in kova-maps-ios `Scripts/fetch_indoor_venues.py`.

## IMDF

| Studio | IMDF |
| --- | --- |
| Building outline | Building + ground Footprint |
| Floor | one Level per building, plus an outdoor Level for areas outside every building |
| Room or area | Unit; services also get an Amenity, named shops and food an Occupant on an Anchor |
| Place | Amenity, or Occupant + Anchor for a named shop, food, bank or pharmacy |
| Connector drawn as an area | a Unit and Amenity per floor and a Relationship from hall to hall |
| Connector drawn as a line or point | an Amenity per floor |
| Path, wall | left out, and said so |

A room writes its own pin (a restroom's Amenity, a shop's Occupant). On import it keeps that pin only while it would write exactly what the file says; when another tool changed it on every floor of the room alike, the room takes the change, and otherwise (a moved pin, another room or source) the pin becomes a place of its own. A place or room pin stays the Amenity or Occupant it came as until its category changes. A place drawn in a room of the same kind replaces the room's own pin, unless it is called something else. Rooms that differ from floor to floor are split. A room from a file gets no pin the file did not have, until its kind changes. A connector has one name and one set of details on all its floors, and the import says when a file's differ. Names are held in one language. After reading a file Studio exports it again in memory and lists anything that would come out differently, sources, venue and address included. An occupant and its anchor share one source. An escalator's direction is a directed Relationship here and `conveying=forward` with `incline=up` or `down` in cells, which the apps do not read yet; a staircase's direction is IMDF only. Hours, phone, website, restriction and accessibility from an imported file are kept when they fit the standard.

The venue shape is the convex hull of everything plus 10 m. IDs are v4-shaped UUIDs derived from Studio's own, or the ones an imported file had. A place with no room under it is left out and listed; "Add building-shaped areas" draws the missing floor area as a normal, editable feature.

Each record carries a `kova_studio` member, declared in the manifest as `imdf:extension:kova-maps:studio#1.0.0`. It holds the Studio feature, its source (and whether a person chose it, `chosen`) and its map element, so an export reads back as the same features. For a published element it also holds what was changed by hand (`edited`, and `placed` for floors), so that everything else follows the published cells when they are loaded again, in any order; `shape` and `floors` tell what another tool changed since, which counts as a change by hand. The venue's member lists the published elements and floors the draft removed, and floors that have no Level because no room is on them. Two things do not make the trip: changes to paths, walls and places IMDF leaves out, and changes to a feature that was then removed with its floor and comes back because its own cell has it on another. If another tool changed the category or name, the change wins, in the cell files too.

Doors, fixtures, walls and other records Studio has no tool for are kept, with the standard's own properties, and written back while the floors, rooms and buildings they name are still there, they lie within their floor's present shape, and no two fixtures or kiosks take up the same space. Malformed ones are skipped on import, and both cases are reported. A file with a record that has no ID is not opened, because the record could not be told from others.

**With `imdf_to_indoor.py`** (kova-maps-ios): it reads the strict export, but it uses the ordinal as the floor number (3A becomes 4), and drops standard categories it does not know (`boardinggate.aircraft`, `baggageclaim`, `privatelounge`, `taxi` …). The "Kova importer" format writes its `gate` category, which is not valid OGC. Export Kova cells directly when the target is the apps.

## Limits

- Shapes over 0.2° or 5,000 corners, floor numbers past ±200, and more than 200 floors or 20,000 features in one plan are refused. Reading, importing and editing share these limits.
- One shape per connector on all its floors; in one piece; no doors (openings), so stairs and escalators link room to room.
- An imported level's own polygon is replaced by the building outline.
- Every label is written with English text, the language of the file; other languages stay beside it on records Studio only keeps. Imported phone numbers must be E.164 (`+17185551234`) and websites `http(s)`; others are left out and counted in the import report.
- The validator covers the rules in OGC's list that this data can break. It is not Apple's IMDF Sandbox; run a file through that before giving it to Apple. State codes are checked against the list for the United States only; elsewhere only their form is.
- `localStorage` holds about five airports. When it is full Studio says so and offers the project file.
- On a phone the editor stacks into one page; it is meant for looking and small fixes.
