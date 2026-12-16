# Prompt for Claude Design: GPS Unit Finder training deck

Copy everything below the line into Claude Design. If Claude Design lets you attach files, also attach `docs/USER_GUIDE.md` (the full reference), `design/visual-system.png`, and a few phone screenshots of the app: the map, Steps & Photos, Guide me, and the Manage screen.

---

Make a training slide deck, 25 slides at 16:9, that teaches people how to use **GPS Unit Finder**. It's a mobile web app that guides delivery drivers to the exact unit, room or entrance inside large addresses like apartment complexes. Admins build the directions, drivers follow them, and drivers send corrections back for an admin to approve.

**Audience:** new drivers (non-technical, often reading on a phone between stops) and the admins who manage them. Present it in a short onboarding session.

**Goal:** after the deck, a driver can sign in, find a unit, follow Guide me and suggest a fix. An admin can add pins and steps, approve suggestions, upload floor plans, review runs and manage driver PINs.

## Visual direction: "Curb Number"
Base the look on road signs and kerb-painted house numbers: something read in one glance from a moving seat.
- **Colour is meaning, never decoration.** Green `#00573A` means the way there and section headers. Yellow `#FFC800` means what you've selected or what to look for. Blue `#0B4EA2` means "you" or a place to stop. Red `#B3151B` means remove or stop. Black `#000` and white `#FFF` carry the text. Concrete grey `#E3E5E2` is the background. Use flat, saturated fills with no gradients, tints or shadows.
- **Shapes:** rectangles with a heavy black edge and small corner radius, like sign plates. Green section panels have an inset white keyline, like a highway sign. Use a teardrop or square to mark a point on the ground.
- **Type:** tall, condensed, very large numerals and headings (Big Shoulders Bold or a similar condensed grotesque). Body text in a plain, rounded park-sign voice (National Park or similar). Use only two sizes of importance.
- **Layout:** lots of space, exact alignment, no clip art, no stock photos of smiling drivers. Wherever a screen is described, show phone mockups with UI screenshot placeholders.
- Number the steps big, like plates along a kerb. The one step that matters on a slide gets the yellow plate.

## Slide outline

1. **Title**: "GPS Unit Finder: right door, first time." Subtitle: Driver & Admin training.
2. **The problem**: GPS gets you to the street, not to unit 57 on the third floor behind the second gate.
3. **How it works (one loop)**: Admin pins and photographs the route → Driver follows Guide me → Driver suggests fixes → Admin approves → everyone gets better directions. Draw it as a circular diagram.
4. **Two roles side by side**: Admin (email + password; edits directly; Manage screen) vs Driver (name + 6-digit PIN; suggests changes; follows guides). Show it as a comparison table.
5. **Before you start**: allow Location, Motion & Orientation (for the compass) and Camera. Add the app to your home screen. Use icons with short labels.
6. **Section divider: DRIVERS** (green panel)
7. **Sign in**: Continue as Driver → your name → 6-digit PIN from your admin. Lost PIN? Ask the admin for a new one.
8. **The map**: label a phone mockup with Menu, Search, Follow, Compass, Recenter, Drop a pin, Pin my location, the parking markers, and the yellow Target banner (Steps & Photos / Guide me / Clear).
9. **Search like a pro**: complex first, then the number. Show it as two plates: 1) type `Burbank` and tap the complex, so a chip appears in the search box; 2) type `57` to get unit 57, its building and floor. A number on its own searches nothing until a complex is picked. `Oak St` → pins on that street. For a plain house number, use Menu → Find address or tap the number on the map.
10. **Guide me, part 1: get ready**: tap Guide me, it saves steps to the phone, you see **Ready**, and it works offline from then on. Answer the one-time recording question (Allow / No thanks); you get the full route either way.
11. **Guide me, part 2: follow the steps**: a photo plus one line per step; swipe left for next and right for back; Show floor plan; tap **Arrived** at the door; Stop to quit early. Show big numbered step plates 1–2–3–4 with the last one in yellow.
12. **3D complexes (Burbank)**: a 3D site view with the route drawn on it, unit chips showing floors, a choice of starting entrance, and roughly how far the walk is. Drag to look around.
13. **Route recording, plainly**: only while the guide is open, only within 1.5 km of the destination, stops after 3 hours, saved offline and uploaded later. A red "Recording" strip shows when it's on.
14. **Steps & Photos**: name, address, notes (gate codes, parking), distance and direction from you, floor plan with the room marked, and the step carousel.
15. **Help fix the map**: a table of what drivers can suggest. Fix step text → Send text for approval. New photo → Suggest a photo. Missing step → Suggest a new step. Missing place → Drop a pin → Send add request. Wrong pin → Request delete. Note: others see your change only after an admin approves it.
16. **Section divider: ADMINS** (green panel)
17. **Build a pin**: Drop a pin or Pin my location → Name, Address (fills in on its own), Building, Floor, Notes → Save pin. Tip: building names connect pins to floor plans and complex search.
18. **Write great steps**: walk the route once; one photo plus one short sentence at each decision point (car park entrance, gate, stairwell, door); reorder with ↑/↓; + Add step. Show a good-vs-bad example step.
19. **The Manage screen (overview)**: six stacked sign plates: Service areas · Step changes waiting · Floor plans · Driver runs · Location requests · Drivers.
20. **Approvals**: step changes show suggested and current side by side → Approve / Reject; approving one suggestion rejects the others for the same step. Location requests (add or delete pin) → Approve / Reject.
21. **Floor plans and runs**: upload a JPG or PNG plan per building, then mark each room from its pin. Runs: trail map, step timeline, why it ended, and CSV and motion downloads. Use stopped or long runs to find steps that need fixing.
22. **Drivers and PINs**: Add driver → the 6-digit PIN shows **once**, so hand it over now. New PIN replaces a lost one. Remove access signs them out right away. Service areas: Add ZIP area, Disable or Enable, Remove.
23. **Admin daily routine**: 1) clear approvals 2) review stopped or long runs 3) onboard and offboard drivers. Show them as three big numbered plates.
24. **Troubleshooting**: a short table. GPS stuck → allow location, tap Retry GPS. Compass dead → allow motion. Guide says Not ready → check signal, tap Try again. PIN rejected → ask admin. My change isn't showing → waiting for approval.
25. **Closing**: "Right door, first time." Who to contact for PINs and help (leave a placeholder).

## Writing rules for the slides
- No more than about 25 words of body text per slide. Put the detail in speaker notes.
- Use the app's exact button labels in **bold**: **Guide me**, **Steps & Photos**, **Send for approval**, **Manage**, **Add driver**, and so on.
- Write plain, direct sentences in the second person ("Tap **Start**."). No marketing language.
- Add speaker notes to every slide, 2–4 sentences, that a trainer can read out loud.
