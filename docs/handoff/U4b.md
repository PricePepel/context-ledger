## Current checkpoint — U4b furnished pixel office (2026-11-19)

Branch `ali/u4b-pixel-office`, stacked on U4 (#51). Ali approved the preview on 2026-11-19 (`docs/console/preview/approved-*.png`).

- `public/console/office-furniture.mjs` draws one top-down room (desks, shelves, plants, windows and daylight, lamps, whiteboard, kitchen, lounge) and exports the agent spots: `seatAt`, `besideDesk`, `loungeSpot`.
- `public/console/office.mjs` keeps `createOffice(svg)` → `{update, anchor, pulse}`, 6 per room and the `RANK` order. Each agent keeps its desk while shown; working agents sit behind it (monitor lit), waiting ones stand beside it, idle ones go to the lounge.
- `public/console/sprites.mjs`: Ali's blue cloud Codex character, and `roleOf` plus `accessoryPixels` for six role props.
- Office colours are `--ctm-office-*` tokens in `docs/brand/tokens.css`.
- Logo: `/console/logo.svg` serves the CTM mark, `docs/brand/ctm-logo.svg`, also used as the favicon. The CSP gained `img-src 'self'` for it; a human should check that change.

Next: swap the vendor sprites for the neutral bot before anything public.
