---
name: design-motion-stack
description: Catalog of Adam's design, motion, 3D and video tools (skills, libraries, CLIs, inspiration sites) with which one to pick per job and how to call or install it. Use when choosing a tool for UI motion, hero visuals, 3D, diagrams, hand-drawn looks, launch films, video editing, captions or background removal, or when Adam says "use the design stack", "what tool for X", or names any tool listed here.
---

# Design + motion stack

Pick by job, then load that skill or install that library. Websites start with `motionsites-web-builder` (next section). The default for all other design work is `taste` (direction) plus `impeccable` (critique and polish). Install libraries per project only, never globally.

## Websites: MotionSites first

For every website, landing page, hero or portfolio, load `motionsites-web-builder` before any other design skill.

1. Read its `examples/INDEX.md` (16 full designs) and match on ICP, brand, theme or product. Then check `media/` (free background videos) and `references/techniques/INDEX.md` (58 effects with code).
2. Close match: build from that design's structure, motion and code. Partial match: take its signature effect or media. No match: say so in one line, then use only the technique recipes.
3. `taste` adapts the pick to the brand, `impeccable` polishes, then check it in a real browser.

House rules win over the example:
- Light theme, even when the example is dark (AIMS and Aletto excepted, or when the client's own brand is dark).
- The client's real photos, logo and copy come before shelf media. Never keep the example's brand names or text.
- Download any shelf media you use into the project; never hotlink MotionSites URLs on a client site.
- Do not reuse the same example for two clients in one market or for sister sites.
- Its example and media files are for building sites only. Never commit them as a collection to a public repo.

Update it with `git -C ~/.local/share/motionsites-skill pull`, and read the diff before using it.

## UI and web design (anti-AI-look)

| Tool | Use for | How |
|---|---|---|
| MotionSites | real finished designs, motion code and background video for websites (first stop) | skill `motionsites-web-builder` |
| taste | art direction for new pages and redesigns; adapts the MotionSites pick | skill `taste` |
| impeccable | critique, polish, audit; writes `DESIGN.md` | skill `impeccable` |
| Hallmark | second-opinion anti-slop direction, `audit PATH`, `study` | skill `hallmark` (only when named) |
| DESIGN.md | per-repo style file every design skill reads | `impeccable` creates it; keep it at the repo root next to `PRODUCT.md` |
| extract-design | pull tokens from a reference URL | skill `extract-design` |

## Motion on the web

| Tool | Use for | How |
|---|---|---|
| GSAP | timelines, ScrollTrigger, SplitText | skills `gsap-*` |
| Motion (motiondivision/motion) | React springs, gestures, layout animation | `npm i motion` (`import { motion } from "motion/react"`) |
| React Bits | animated text, backgrounds, cursor effects | skill `react-bits` |
| transitions.dev | dropdowns, modals, toasts, micro-interactions | skill `transitions-dev` |
| Lottie (airbnb/lottie-web) | After Effects exports in the browser | `npm i lottie-web`, or `@lottiefiles/dotlottie-react` for React |

## 3D, figures and illustration

| Tool | Use for | How |
|---|---|---|
| Three.js | raw WebGL scenes | `npm i three` |
| React Three Fiber | Three.js as React components | `npm i three @react-three/fiber @react-three/drei` |
| Anatomy | interactive isometric "machine" figures that explain a system | skill `anatomy` (Node 20.10+, Chrome) |
| Rough.js | hand-drawn sketchy SVG/canvas look | `npm i roughjs` |
| tldraw | plan scenes and storyboards on a canvas; embeddable whiteboard SDK | tldraw.com for a quick board, `npm i tldraw` to embed |
| Blender MCP (ahujasid/blender-mcp) | agent-driven Blender 3D scenes and renders | Blender is installed. Per project: `claude mcp add blender -- uvx blender-mcp`, then enable the addon in Blender. Ask Adam before adding it. |
| vork (voyager-so/vork) | headless GPU 3D + VFX rendered to MP4 by the agent | research preview, source-available, not installed. Ask before installing from its GitHub releases. |

## Video

| Tool | Use for | How |
|---|---|---|
| HyperFrames | HTML to MP4 (house default for promo videos) | `packs on video`, then the `hyperframes*` skills |
| cinetic | directed launch films, teasers, logo stings on Remotion | skill `cinetic` (Node 22+, ffmpeg 6+) |
| Remotion | React video; official agent skills | skill `remotion-best-practices` routes to the `remotion-*` skills. Company use may need a paid license (`remotion-license`). |
| Motion Canvas | code-driven explainer animations | `npm init @motion-canvas@latest` |
| Manim | math and diagram animation (3Blue1Brown) | `brew install cairo pango pkg-config && uv tool install manim` |
| product-launch-video | launch video playbook | skill `product-launch-video` |

## Editing, captions, cleanup

| Tool | Use for | How / status |
|---|---|---|
| FFmpeg | cut, encode, mix anything | installed (`/opt/homebrew/bin/ffmpeg`) |
| Whisper | local speech to text | installed (`whisper`) |
| WhisperX | word-level timestamps for burned-in captions | `uv tool install whisperx` |
| auto-editor | remove silence and dead air | `uv tool install auto-editor` |
| LosslessCut | trim without re-encoding (GUI) | `brew install --cask losslesscut` |
| rembg | background removal from images | `uv tool install "rembg[cli]"`, then `rembg i in.png out.png` |
| video-use (browser-use) | conversational edit of real footage: cut, grade, subtitles | not installed: needs `ELEVENLABS_API_KEY` (paid). Ask first, then `git clone https://github.com/browser-use/video-use` |
| media-use | voiceover, captions, bg removal inside HyperFrames | skill `media-use` (video pack) |

## Inspiration (look before you build)

- godly.website: best-in-class sites
- landing.love: landing pages sorted by style
- vanta.supply: animated visuals for heroes
- reactbits.dev: animated components (see `react-bits`)
- tympanus.net/codrops: free web animation demos with source

Use them as references with `extract-design` or as direction for `taste`. Never copy a site wholesale.

## Rules

- Any new npm/uv install is per project and goes through that repo's normal checks.
- Paid keys or new MCP servers (ElevenLabs, Blender MCP, vork) need Adam's yes first.
- Check every motion result in a real browser at phone and desktop widths and respect `prefers-reduced-motion`.
