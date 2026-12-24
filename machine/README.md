# sawwiq-machine

Builds vertical promo videos (1080×1920) from an HTML/CSS template + FFmpeg, fully from the command line.
Everything here is free and open source. No paid tool, no API key, no account.

The video that ships with this package (`out/sawwiq.mp4`) was produced by exactly these files, from
`clients/sawwiq.json`. A new client needs a new JSON file, not code edits.

---

## 1. What it needs on the machine

| Requirement | Version | Why | Check |
|---|---|---|---|
| Python 3 | 3.8+ | generates the scene HTML + the build script | `python3 -V` |
| Node.js | 18+ (needs global `fetch` and `WebSocket`) | drives Chrome to screenshot each scene | `node -v` |
| Chrome or Chromium | any recent | renders the HTML scenes | `google-chrome --version` |
| FFmpeg | 5+ with `libx264` and `aac` | motion, transitions, audio mux | `ffmpeg -version` |

No npm packages, no pip packages, no `package.json`, no `requirements.txt`. Standard library only.

If Chrome is not on `PATH` as `google-chrome`, point to it:

```
export CHROME_BIN=/usr/bin/chromium
```

FFmpeg path can be overridden the same way: `export FF=/usr/local/bin/ffmpeg`.

### Fonts
The Arabic font (Cairo, 5 weights) ships in `fonts/` as `.woff2` + `fonts/cairo-faces.css`
(Cairo is licensed under the SIL Open Font License, free for commercial use).
The font is loaded through a `file://` URL, so the machine must be able to read the package folder.

The logo ships as `assets/logo-icon.svg` (vector, no dependencies).

---

## 2. Run it

```
python3 machine.py clients/sawwiq.json     # 1. generates build/sawwiq/  (html + jobs.json + build.sh)
node render.js build/sawwiq/jobs.json      # 2. screenshots every scene to PNG  (~40s)
bash build/sawwiq/build.sh                 # 3. ffmpeg: motion + transitions + audio  (~2 min)
```

Output: `out/sawwiq.mp4` — 1080×1920, 30 fps, 22.4 s, H.264 + AAC.

Step 1 prints the final duration and whether audio was found. Step 2 prints one line per PNG.
Step 3 prints `done -> out/sawwiq.mp4`.

You can run steps 1 and 2 from anywhere; step 3 changes into its own folder by itself.

---

## 3. Adding a new client

Copy `clients/sawwiq.json` to `clients/<name>.json`, then change:

1. **`slug`** — output file name.
2. **`colors`** — take them from the client's own site CSS, not from taste. `green` is the accent,
   `ink` the dark background, `light` the light background, `text` the body text color.
3. **`brand`** — Arabic name, Latin name, the pill label, tagline, domain, and the small legal note
   on the last scene.
4. **`logo.icon`** — path to the client's SVG.
5. **`scenes`** — 4 to 6 scenes. Each one has a `kind` (see below), a `theme` (`dark` or `light`),
   a `dur` in seconds, and its own text.
6. **`audio`** — the voice-over files and the millisecond at which each one starts. If you leave
   `audio.files` empty, the video is rendered silent and everything else still works.

Then run the three commands with the new slug.

### Scene kinds

| kind | What it draws | Main keys |
|---|---|---|
| `hero` | big logo + wordmark + tagline + pill, centered | `headline`, `sub` |
| `shot` | headline + sub + a real site capture inside a browser frame | `shot`, `frame_top`, `frame_w`, `frame_h`, `bar_label`, `img_offset`, `h1`, `top` |
| `cards` | headline + sub + a wrapped grid of labeled cards | `items` (array), `items_top`, `line_top` |
| `packages` | headline + sub + browser frame + 3 price cards | `shot`, `packages` (`name`, `range`, `featured`), `cards_top` |
| `steps` | headline + sub + numbered steps | `items` (array), `items_top`, `line_top` |
| `cta` | logo + big closing line + green pill + tagline + note | `lines` (array) |

All position values are pixels in the **2× canvas** (2160×3840) because scenes render at `scale: 2`
and FFmpeg scales them down to 1080×1920. So `top: 300` means 150 px in the final video.

### Captures
Take real screenshots of the client's live site (desktop ~2880×1800, mobile ~1290×2796) and drop
them in `assets/captures/`. If the site uses emoji and they render as empty boxes, install a colour
emoji font first (Twemoji COLR, CC-BY 4.0):

```
mkdir -p ~/.fonts && cp TwemojiMozilla.ttf ~/.fonts/ && fc-cache -f
```

### Voice-over
The machine does not synthesize speech. Record or generate the lines elsewhere, split them into one
file per scene, and list them with the start time of each in `delays_ms`. Keep ~0.15 s of silence at
the head and tail of each file. The mixer uses `amix` with `normalize=0`, so no automatic level
change is applied.

---

## 4. What it does under the hood

- **Text motion**: every scene is rendered twice — `s<N>a` (text lower and faded) and `s<N>b` (final).
  A 0.35 s crossfade between them, before the zoom starts, reads as the text sliding in while the
  background stays still.
- **Camera motion**: `zoompan` between 1.00 and 1.06, alternating direction per scene.
- **Transitions**: `xfade` with `fade`, `smoothleft`, `smoothright`; the offsets are computed from the
  scene durations so the total length is `sum(dur) − transition × (scenes − 1)`.
- **Audio**: `adelay` per file, then `amix`, then `apad`/`atrim` to the exact total length.

---

## 5. Known limits (read before promising anything)

1. **No text-to-speech.** Voice-over must arrive as files. Any client needing a voice needs that step
   done outside the machine.
2. **No music.** No licensed track is bundled. Silent except for the voice.
3. **sRGB only** — no colour management. Fine for social, not for print.
4. **Motion is limited** to text entrances, zooms and transitions. No shape animation, no 3D.
5. **Positions are hand-tuned per layout.** Long headlines will overflow; check the rendered PNGs in
   `build/<slug>/` before shipping. They are the proof of what the video shows.
6. **Chrome must be able to read the package folder** (`file://` access), otherwise fonts, logo and
   captures come out blank. If a PNG is blank, this is the first thing to check.

---

## 6. Folder map

```
machine.py              config -> HTML scenes + jobs.json + build.sh
render.js               jobs.json -> PNGs (drives Chrome over the DevTools protocol)
clients/sawwiq.json     the SAWWIQ configuration (working example)
fonts/                  Cairo woff2 + cairo-faces.css
assets/                 logo SVG + captures used by the example
audio/                  the six voice-over files used by the example
build/<slug>/           generated: scenes, PNGs, clips, build.sh
out/                    final MP4s
```
