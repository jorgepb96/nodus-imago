# Then and now in the image workshop — design

## Intent

A researcher holds historical photographs of places that still exist. Setting
one beside a photograph of the same place today (rephotography) shows what
changed, and it is one of the most shared kinds of image a collection can
produce. «Antes y ahora» is a section of the image workshop, next to the AI
engines, where two or more photographs of one place are aligned, compared
and composed into a finished image to export.

What makes it more than a slider is **alignment**: an old photograph and a
present-day one never share framing, lens or viewpoint, so they are laid one
over the other only after the researcher marks a few points that are the same
in both (a corner, a window, a bell tower). The rest follows from that.

## What exists

- The workshop (`WorkshopView`, `electron/workshop`) treats one image at a time
  and saves versions of a record. Its sub-sections (Restauración, Colorización,
  Escalado) are listed under it in the side menu while working there.
- `ImagePicker` (CompareView) finds records in any database and returns image ids.
- `ThenNow` (map) shows Wikimedia Commons photographs near a located record,
  side by side or with opacity. Only the coordinates are sent, on request.
- `BeforeAfter` (RestorationsView) is a divider between two images.

## Approaches considered

1. **Interactive comparison in the page (CSS), finished images rendered by the
   service from the same description (chosen).** The researcher drags the
   divider with no delay (a homography is a CSS `matrix3d`), and the exported
   image is drawn from the same composition by sharp and plain arithmetic, so
   a design previewed is the design exported.
2. **Everything in a canvas in the page.** The 2D canvas cannot draw a
   perspective, and images from `imago://` would taint it; WebGL would be a
   second renderer to maintain.
3. **Everything rendered by the service.** Simple and exact, but dragging a
   divider through a render loop feels sluggish. It is used only for the
   design step, where nothing is dragged continuously.

## The composition

One saved object, created when the first image is chosen and saved as it
changes (no «save» button, as in the comparison boards):

- `name` — the historical record's title by default.
- `layers` — two to six images, in order. The first is the **reference**: the
  framing every other image is aligned to. Each layer has a source (an image of
  a record, a file the researcher added, or a Wikimedia Commons photograph),
  a label (the year, read from the record's date or the Commons date) and a
  credit line, and — except the reference — its alignment points.
- `compare` — how the interactive view compares (mode and its values).
- `design` — the template, frame, texts and output size of the finished image.

Files the researcher adds (dropped, chosen with a dialog, or a Commons photo
downloaded on choosing it) are copied into the collection under their SHA-256
(`then-now/<hash>.<ext>`, table `then_now_files`), so a composition still
opens offline, exports, and travels in backups with its files.

## Alignment

Pairs of points, one on the reference and one on the other image:

- 2 pairs: move, scale and turn (similarity);
- 3 pairs: also stretch (affine);
- 4 or more: perspective (homography, least squares when more than four).

«Afinar puntos» refines each point of the moving image by searching, within a
small window, for the patch of gradients that best matches the one around the
reference point (normalised cross-correlation). It does not try to find points
on its own: between a 1920s print and a phone photo, automatic matching fails
more often than it helps, and a wrong automatic alignment is worse than none.

The overlay while aligning shows the moved image at half opacity over the
reference, so the researcher judges the fit as they add points. The area both
images cover is used by default («Recortar a la zona común»); otherwise the
reference fills the frame and the moved image leaves blank edges.

## Compare (interactive)

- **Divisor**: a line to drag; vertical, horizontal or at any angle; with a
  soft edge; the line can be hidden.
- **Transparencia**: one image over the other.
- **Lupa**: a circle that follows the pointer and shows the other image.
- **Parpadeo**: alternates the two images, to spot what changed.
- **Lado a lado**: both aligned images next to each other.
- **Secuencia** (three or more images): a time slider that fades from each
  image to the next.

With three or more images, the divider, transparency, magnifier and blink
compare two of them, chosen in the side panel.

## Design (finished image)

Seven templates, each from the same layers:

- **Divisor** — one frame, the line and the years as badges.
- **Díptico** — side by side (or one above the other for wide images).
- **Ventana al pasado** — today's photograph with a window, aligned, onto the
  old one, with a white edge and a shadow.
- **Fundido** — a soft gradient from the old image to the new one.
- **Mosaico** — every image in a grid with its year (three or more).
- **Tira cronológica** — every image in a row on a time line.
- **Recorte superpuesto** — one image as the background and only a part of
  another over it, aligned: a rectangle, an oval or a shape drawn by hand on
  the preview, with its opacity, a soft edge and an optional outline (people
  of the past in today's street, or the other way round). Its mask is one SVG
  shared by the preview and the export; its animation fades the part in and
  out.

Frames: none, thin line, mat (passe-partout), Polaroid, archive card, dark.
Texts: title, subtitle, a label per image, and credits (on by default; built
from each layer's source: database and record, or author and licence of a
Commons photograph). Type: serif, sans or typewriter. Output: long side 1600,
2400 or 3600 px.

The preview of the design is rendered by the service at a small size a moment
after each change, as the workshop does.

## Export

- PNG or JPEG of the design.
- Animated GIF or WebP: the divider sweeping across, or a fade through the
  images, at most 1200 px.

## Entry points

- The side menu, under «Taller de imágenes», with the AI engines.
- The map's «Entonces y ahora» window: «Abrir en Antes y ahora» with the
  record's image and the Commons photograph chosen.
- The record panel: «Antes y ahora» with the record's image as the reference.

## Privacy

Nothing leaves the computer unless the researcher asks for Commons
photographs; then only the coordinates of the record are sent, and the photo
chosen is downloaded from Wikimedia's servers.

## Simplicity

The empty section asks for two images (an old one and a recent one) and
nothing else. Alignment is offered as the next step but can be skipped; the
design step opens with a template already chosen and every text filled in.

## Testing

- Pure functions (`shared/thenNow.ts`): transforms from 2/3/4+ point pairs,
  inversion, `matrix3d`, common area, labels and credits, layouts of every
  template.
- Service: the composition store, file import by hash, the renderer
  (alignment on synthetic images with a known warp; every template renders).
- The app, with real photographs: choosing, aligning, comparing, designing,
  exporting.
