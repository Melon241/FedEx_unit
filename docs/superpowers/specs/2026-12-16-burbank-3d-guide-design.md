# Burbank complex 3D guide — design

## Intent
Drivers delivering to the Burbank complex (18307 Burbank Blvd, Tarzana) get lost among ~45 small
buildings. Today Guide me shows admin step photos. For Burbank units, Guide me should show a 3D model
of the complex with the walking route drawn in it, step by step, so the driver sees where to go and
which way to turn.

## Inputs
- Clean top-down site render (unit numbers per building), the aerial photo, and the site plan sign.
- Unit numbering: the lower number is floor 1, the higher the upper floor. Two-storey stacks are
  `47 · 48` (47 floor 1, 48 floor 2). Three-storey stacks in the north block and the two blocks east of
  the pool are `117 · 217 · 317` (floors 1, 2, 3).
- Pins already exist for every stack, named exactly like that (e.g. `117 · 217 · 317`, `47 · 48`).

## Goals
- A 3D model of the complex built in Blender (headless Python script), exported as one GLB.
- Each unit on each floor is its own named mesh (`unit_48`), so the app can highlight one unit.
- Guide me for a Burbank pin: route from an entrance to the unit's building, shown as 3D steps
  ("Walk 30 m west", "Turn left…", "Take the stairs to floor 2", "Unit 48").
- Works offline after the guide loads, like the step photos.

## Non-goals
- Exact survey accuracy. Footprints are traced from the site render; scale is about 0.14 m per pixel.
- Indoor stair or door positions (not known). The route ends at the building edge nearest the unit.
- Other complexes. The site data is Burbank-only, but the code takes a site file so more can follow.

## Approaches
1. **Blender builds the model; app routes on the same layout data (picked).** A layout JSON is the
   single source. Blender reads it and writes the GLB; the app reads it to find routes on a grid.
2. Build the geometry in three.js at runtime from the JSON, no Blender. Smaller, but the user asked
   for Blender, and Blender makes the roof labels and later hand edits easy.
3. Hand-model in Blender, route on a hand-drawn path graph. Nicer model, but every change is manual.

## Design
- `scripts/burbank/build-layout.mjs` writes `src/data/burbank-site.json`: pixel rects for buildings,
  unit stacks (with units per floor), pool, parking, roads, trees, entrances, scale and origin.
- `scripts/burbank/build_model.py` (Blender 4.3, `--background --python`) reads the JSON and exports
  `public/models/burbank.glb`: ground, roads, parking stripes, pool, trees, per-unit-floor boxes,
  red roofs, roof number labels.
- `src/utils/siteRoute.ts`: grid A* over the site (buildings blocked), smoothed by line of sight,
  then turned into steps with distances, compass directions and left/right turns, plus a stairs
  step for floors above 1 and a final unit step. Unit tests cover parsing and routing.
- `src/components/Site3DView.tsx` (three.js, lazy-loaded): loads the GLB, draws the route as a
  ribbon with moving arrows, highlights the target unit, fades floors above it, and moves the
  camera to frame the current step. Drag to look around.
- Guide me: when the pin name matches Burbank stacks and the pin is within 1 km of the site, the
  Ready screen shows the 3D overview, a unit picker (e.g. 117 / 217 / 317) and an entrance picker
  (front gate default). Start runs the 3D steps first, then any admin photo steps. Burbank pins
  with no photo steps can still be guided.

## Left to the builder
Colours, camera distances, arrow animation and label sizes.
