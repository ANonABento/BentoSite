# bentOS — Kevin Jiang portfolio

Next.js 16 + Tailwind 4. Routes:
- `/`: the BentoGrid, an infinite pannable canvas of project cards with a morphing search card and a pinned intro card. Its behaviour comes from v1 and Kevin likes it; improve it incrementally, don't rewrite it.
- `/projects/[id]`: gone; redirects (next.config) to `/?project=<id>`, which opens the viewfinder.
- `/?project=<id>`: the board with that project open in the viewfinder (`src/components/Viewfinder`). Clicking a card grows it into the viewfinder over the board; Esc, the backdrop or Back closes it.
- `/projects`: a plain list of every project.
- `/studio`: dev-only board editor (404 in production). Drag and resize cards, pick, upload and frame images; ⌘S writes `src/content/layout.json` through `/api/studio`, uploads land in `public/projects/<id>/` through `/api/studio/upload`, and each project's viewfinder list is saved into its JSON through `/api/studio/project`.

Content is plain JSON in `src/content/`, read at build time by `src/lib/content.ts`. The build fails if any project file contains `TODO(`.
- Jobs are in `portfolio.json` `experience`. Each one is a card, `job-<id>` (`getJobs`): its row on the intro opens the viewfinder, and /studio lists it (under the intro, and in Unplaced) so its photos and viewfinder can be edited. Uploads land in `public/projects/job-<id>/`; images are saved onto the experience, and a custom viewfinder list too. Place it from the studio if it should also be a board tile. The intro still shows the four most recent.
- The résumé is `public/Kevin-Jiang-Resume.pdf` (short link `/resume`); `npm run resume` re-downloads it from the Google Doc.

## BentoGrid (`src/components/BentoGrid/`)
- The camera and pan momentum live in `core/useCamera`.
- The board is one tile repeated in every direction. The tile is hand-laid in `/studio` and saved to `src/content/layout.json`: the tile's size in cells, and each card's cell, size (any WxH up to 4x3) and `look` (image, focal point, zoom, variant `full`/`image`/`text`, description). `layout/tile.ts` turns it into slots and `core/useTiledBoard` renders the copies near the viewport. Nothing spawns, despawns or gets cloned, so panning back always shows the same cards in the same places. The tile wraps: a card's top-left is inside it, but the card may hang over the right or bottom edge into the next copy (filling the gap opposite), so seams needn't be straight; optional `shift` offsets each row of copies like brickwork (`layout/boardLayout` has the wrap math). Projects missing from layout.json aren't on the board.
- Rendered cards have instance ids, `<card id>@<copy col>,<copy row>`. The data behind them is shared, so `onCardSelect` receives the real card.
- `src/lib/board.ts` builds the board's cards from content plus the layout, for both `/` and `/studio`. The camera opens with the home group (intro, search, contact) centred.
- The search card's sticky and morphing states live in `cards/useSearchCardState`. While its slot is off screen it sticks to the edge. Every other copy of the tile shows an empty dashed dock in its place, and the first dock to come fully into view takes the search card, which glides there. Against a top or bottom edge the card folds down to its input row; against a side it shrinks to a drawer tab (showing the query and match count), and clicking it or pressing `/` slides the input bar out from that edge without moving the camera.
- Filtering dims the cards it leaves out, in place, so the board keeps its shape. Pinned cards (intro, contact) always pass.
- Thumbnails are real: photos, screenshots or CAD renders. A project with nothing real to show gets the `text` variant, never generated art. A project's `media.preview` is a short muted mp4 cut from real footage (card aspect at 1.25x, a few hundred KB) that the card plays over its image while hovered. Muted cards (filtered out) go grayscale and dark rather than transparent; hover brings an unlit card's colour back.
- The camera's base zoom scales with the window (`fitZoom`, with references in `CAMERA`). The visitor steps zoom through `CAMERA.zoomLevels` (multiples of it) with the search card's −/+ buttons, the - and = keys, or a trackpad pinch; R resets it. Docked, the search card zooms with the board (content scaled); stuck to an edge it's back to default size.
- The walls between cards are `views/BoardField`: purple ink, a WebGL2 fluid sim (`views/inkField.ts`: flow at half resolution, ink at full resolution and unclipped by the walls so seams stay smooth, reprojected through the camera so it stays on the board). The pointer stirs it, and so does panning or zooming under it; cards are walls, so it routes through the seams, and cards the filter dims aren't, so it opens into them (they fade to ghosts while it runs, via `data-board-ink` on <html>). It sleeps about 9 s after the last stroke (only the faint breathing base is drawn, a few frames a second) and pauses while the viewfinder is open. Quality has levels (`LEVELS` in inkField): a machine starts at the one its hardware suggests (`startLevel`: phones, tablets and software rendering get the floor, which has no sim, only the base and a pointer glow; few cores, little memory or an Intel GPU start lower; battery one lower again) and steps down, ink carried over, when the median frame runs slow. Without WebGL2 the walls are flat colour.
- Boot (`_components/TrayFill`, once per tab session, not for deep links or reduced motion): the cards drop in, rippling from the centre. On desktop the board opens zoomed out for it (`intro` prop → `useCamera`'s `introZoom`) and `settle` glides in to the home group; any wheel, drag or key hurries it. While it runs the board is frozen at the opening view and cards the landing view won't show are plain stand-ins (`DesktopCardLayer` `live`), swapped for real cards once it lands; the card layer is memoised so camera moves don't re-render cards.
- The engine reads the CSS variables defined at the top of `src/app/globals.css`.

## Prologue (`src/components/Prologue/`)
- **Not mounted.** The board has been up from the start since "Run a violet current through the tray walls" (2dad07c); the code and assets are kept so it can come back. To restore it, revert that commit's change to `ProjectsGridClient.tsx`. The rest of this section describes it as it was.
- A visit that gets the boot gets the prologue first, over the page: a robot maid wakes in a dark CRT's reflection, tidies her headdress, wipes the glass and switches the TV on, and the camera dives into the screen. At the dive it hands off: the board mounts and boots underneath while the prologue fades. Skip, Esc or Enter hand off at once, and any failure (no WebGL, a missing file, nothing on screen in 10 s) goes straight to the board. `?noprologue` turns it off.
- Desktop runs the live scene (`engine/prologue.js`, plain JS typed by `.d.ts`, three.js); phones play `public/prologue/prologue.mp4`, a recording of it. Sound is opt-in (`engine/sfx.js`, synthesised).
- The script is `prototypes/crt-site/PROLOGUE.md`. `prototypes/crt-site/index.html` runs the same engine with a tuning GUI and scrubbing (`?t=`); serve the repo root with `python3 prototypes/crt-site/serve.py` (port 4173, caching off so edits show on reload). How to edit it: `prototypes/crt-site/EDITING.md`.
- The prologue is edited in Theatre.js on the tuning page: its timeline is the scene's clock (scrub, play, keyframe), objects Retime (`hold`: pauses), Camera (the shot keyframed up to the dive, seeded from the scripted glass shot and pull-back), Her / body, head, eyes, hands and Lights / scene (the script's own channels, seeded into keys by `prototypes/crt-site/seed.js`; `use` 0 plays the script), Lights / gain (multipliers), and `Settings / …` (the click time, headdress, eyes, light). SAVE writes `src/components/Prologue/theatre-state.json` through `serve.py`; the site plays that file with `@theatre/core` (`engine/timeline.js`), never the studio. A new editable value is a `TL.define` prop in prologue.js, read where it's used.
- The model is `public/prologue/robot-maid.glb`, built in the separate `lochara` repo (`~/lochara`, `blender/vroid_maid.py`; see its README). Re-record the phone video after changing the scene.

## Viewfinder (`src/components/Viewfinder/`)
- Opening from a card, the card's picture flies into the gallery (`morph.ts`: a ghost copy measured off the live <img>, opening from the card's crop to the whole image) and back on close; the gallery opens on the image the card shows. The description's markdown renderer is a separate chunk, prefetched while the board is idle.
- The board's animations use framer-motion's `m` components under `LazyMotion` (`domAnimation`, strict) in `ProjectsGridClient`: a plain `motion.*` there throws. Layout and drag animations aren't loaded.
- A project's media, in tabs: all its images in one gallery, then a tab per video (YouTube, Vimeo, file), embed (any page in a frame, e.g. a live demo), 3D model (.stl/.glb) and PDF.
- The list is `media.viewfinder` in the project's JSON, edited in `/studio`. Without it, the project shows its images, then its live demo (`viewfinderItems` in `src/lib/board.ts`).
- three.js is loaded only when a 3D tab opens. Models are centred and scaled to a fixed size, so any unit works.
- While open it takes the keyboard (capture phase), so the board's WASD, R and / stay still; ⌘/Ctrl shortcuts pass through.

## Design (project pages)
- Pages are built as a bento tray: `.tray` holding `.cell` compartments. Orange is for links and highlights; purple is for terminal text, in-progress status and focus.
- The CRT look (`.crt`, VT323, `.wordmark`) is for system and meta info only.

## Checks
`npm run lint && npm run type-check && npm run build`

v1 (boot screen, 3D, games, chat) is at tag `v1-bentos`.
