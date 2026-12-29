# Changelog

Notable changes to ShrinkRay. The format loosely follows
[Keep a Changelog](https://keepachangelog.com/). Versions are milestones, not
npm releases.

## [Unreleased]

### Fixed

Browser app:

- Phones: the page was wider than the screen, with the theme button out of view.
- "Target a size" gave up after three tries. It now searches all the way down,
  shrinks the picture only when it must (as the page always said), and a miss is
  reported as a missed size, not a missed fidelity. PNG over budget is flagged too.
- "Lossless" with WebP or AVIF was a normal lossy encode labelled lossless. Both
  are now exact, and JPEG says it can't be. Leaving the Lossless preset brings
  your format back instead of staying on PNG.
- Auto could pick JPEG for a transparent picture and fill the clear parts white.
- The tuner could show, and apply, the result of an earlier setting. It also
  ignored the Resize the picture was made with.
- Clear while pictures are still compressing now works and stays cleared.
- A file dropped beside the box no longer makes the browser leave the page. ZIPs
  and other files that can't be opened get a message instead of nothing.
- One failed encoder download no longer breaks that format until a refresh.
- A picture too tall for WebP says so, instead of "Encoding error."
- Rename numbers follow the order the files were added. Characters a file system
  refuses become dashes.
- On a touch screen a swipe over a picture scrolls the page again.
- Keyboard: the before/after divider and "Download all" can be reached.
- "+434% smaller" now reads "+434% larger". Animations and JPEGs made from
  transparent pictures carry a note. The metadata checkbox never did anything, so
  it now states the fact: metadata is always removed.

Shared metric:

- Images under 64 px on their short side always scored badly, down to 0, even
  when identical. They are now scored on the scales they have.
- In the browser, colour hidden under transparent pixels counted as damage.
- Safari's engine scored larger photos near 9 instead of about 50, so files came
  out far bigger than needed with a false warning. The original and the result are
  now shrunk the same way before they are compared.

CLI and local web UI:

- `shrinkray photo.jpg --format jpeg` wrote over the original. It now writes
  `photo-compressed.jpg`. Two inputs with the same name (`a.jpg`, `a.png`) no
  longer write over each other.
- A file that can't be read counts as failed in the total and the exit code.
- Two dropped files with the same name each show their own "before" picture.
- A batch or file that grew reads "larger" here too, not "-8% smaller".
- `REPORT.txt` marked kept originals as "score undefined" and "target not reached".

## [1.4.0] - Faster on big photos, and it never looks stuck

A folder of 24 to 48 megapixel photos was slow to compress and looked frozen on
the "Reading ZIP" step while the first huge image encoded.

### Added

- A Resize control in the main panel: Keep original size (default), or cap the
  longest edge at 4000 / 2560 / 1920 / 1280 px. A 24 MP camera photo encodes
  several times faster at 2560 px, which is plenty for most websites. The
  Advanced "Custom max px" field stays in sync with it.
- A heartbeat on the processing stream. A single high-resolution photo can take
  10+ seconds to encode, and during that gap the browser buffered the earlier
  events so the UI sat on "Reading ZIP". The server now sends a heartbeat every
  second, so the stream keeps flowing, the stage moves to "Compressing" right
  away, and the panel shows which file it's working on.

### Fixed

- The before/after divider line was drawn on the clipped "before" layer, so it
  fell in the clipped-away region and never showed. Moved it onto the compare
  container at the split, with a white outline so it reads over any image.
- Removed the em dashes from the UI labels and messages.

## [1.3.0] - Resumable uploads and reliable downloads

Makes the upload and download robust enough to trust with big files.

### Added

- Chunked, resumable uploads. A ZIP is uploaded as 8 MB chunks, up to four in flight at once, and a dropped chunk is retried on its own instead of restarting the whole upload. Progress reflects real bytes stored on the server.
- The download now starts automatically the moment the ZIP is ready, with the Download button kept as a fallback in case the browser blocks the automatic one.
- HTTP Range support on downloads, so the browser shows real download progress and can resume an interrupted download.

### Fixed

- After compressing, the Download button could do nothing if the result was no longer available. The server now returns `410 Gone` for an expired result and the UI says "This download expired. Please compress again." instead of failing silently.

### Changed

- New endpoints for the upload flow: `POST /api/upload/init`, `PUT /api/upload/chunk/:id`, `GET /api/upload/status/:id`, `POST /api/upload/process/:id`. The old raw-body `POST /api/compress-zip` stays as a fallback.

## [1.2.0] - Large uploads and staged progress

Handles archives from a few hundred MB up to several GB, and shows what's
happening at each step.

### Added

- Streaming, memory-bounded ZIP processing. The upload streams to a temp file, the archive is read one image at a time (yauzl), each image is compressed on the worker pool, and the result is streamed into the output ZIP on disk (yazl). Peak RAM is bounded by `workers × one decoded image`, not by the archive size, so a 400 MB ZIP and a 4 GB ZIP use about the same memory.
- A real upload-progress bar. The client uses `XHR` instead of `fetch` (which can't report upload progress), so a 400 MB upload no longer looks frozen.
- A staged status panel: Uploading, Reading, Compressing (with a live count, running size saved, and an ETA), Packaging, Ready.
- `SHRINKRAY_WORKERS=N` to set the pool size for your machine's RAM and cores.

### Changed

- The quality search now stops climbing near the top of the quality range once a target is clearly out of reach. This removes the WebP-to-q100 balloon on already-compressed sources.
- Auto mode skips formats that can't beat the current best size.
- The default pool size leaves some headroom: `max(2, min(cores - 2, 8))`.

### Fixed

- Uploading a large ZIP (for example 431 MB) failed. The whole upload was buffered in memory and unzipped at once, which ran the process out of RAM.

## [1.1.0] - ZIP in/out and parallel batches

### Added

- ZIP in, ZIP out, with the folder structure preserved, plus a `manifest.json` and a `REPORT.txt`. Originals are kept when a re-encode would make them larger.
- A worker-thread pool, so batches use every core instead of one.
- Download all as ZIP for a batch of loose images.

### Changed

- Batches are about 4× faster (119 s to 28 s for 8 photos, auto + balanced), from encoding out of raw pixels, sharing one decoded source and metric reference across formats, seeding the search with an early exit, and dropping AVIF effort from 4 to 3.

## [1.0.0] - Initial release

### Added

- Local-first image compressor with two modes: keep visual quality (smallest file under a perceptual DSSIM ceiling) or target a size (fill a KB budget).
- Formats: AVIF, WebP, JPEG, PNG, and optional JPEG XL (via `cjxl`).
- A web UI with drag-and-drop and a before/after slider, a CLI, and a library API.
- A hand-written multi-scale DSSIM metric in CIELAB, and a `calibrate` tool to re-tune the thresholds for your own images.
