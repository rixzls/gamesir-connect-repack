# gamesir-connect-repack — session conventions

- Project root: this directory (symlinked at `~/gs` — the real path wraps in
  zsh; use the symlink for short commands).
- Resumable state + full history: `HANDOFF.md` (local only, gitignored —
  read it first).
- Rebuild: `node patches/apply-patches.mjs --root .` (30 actions, idempotent)
  then `rsync -a --delete linux/ ~/.local/share/gamesir-connect/`.
- Launch: `~/.local/bin/gamesir` (detached, single-instance dedupes).
  Kill: `pkill -x gamesir`.
- Device: Tarantula 8K = T3CE, 3537:103d, config on hidraw (find via
  `for h in /sys/class/hidraw/hidraw*; do grep -qi 3537 $h/device/uevent && echo ${h#/sys/class/hidraw/}; done`).
- Validate: `GS_ROOT=$PWD GS_HID=/dev/hidrawN ELECTRON_RUN_AS_NODE=1 timeout 180 linux/gamesir patches/validate.mjs`.
- Version drift checklist for a future release: `GS_COLLECT_DRIFTS=1 node patches/apply-patches.mjs --root <root>`.
- Repo: github.com/rixzls/gamesir-connect-repack (public).

## z-stack skills (installed in `~/.agents/skills/`)

- 11 skills from duolahypercho/z-stack (evidence, pr-evidence, ambitious,
  ui-demo, game-audit, game-cinematic, game-ref-audit, car, bird,
  tpose-turnaround, street-cad). Invoke: plain language, or force with
  `/skill:<name>` (e.g. `/skill:evidence`). Skills are local-only patched:
  no third-party APIs; bird stays `--creator off --audio-creator off`;
  game-ref-audit real-spot photos are user-supplied (`--ref`); don't run
  `setup_providers.py --install` (curl|bash) or register the ElevenLabs MCP.
  Only network path kept: pr-evidence git-pushing to this repo's own
  `z-stack-evidence` orphan branch.
- Capture route for `/skill:evidence` (project-specific): launch
  `~/.local/bin/gamesir`, wait for the window, `gnome-screenshot -w -f <png>`,
  `pkill -x gamesir`. Same route/flags/window state for before and after.
- Blender: `BLENDER_BIN=~/.local/share/Steam/steamapps/common/Blender/blender`
  (Steam wrapper, 5.3.1, headless `--background --python`). Scripts target
  Blender 4.2+/5.x; if 5.3 chokes, pin the 5.1 folder or switch Steam beta
  to v5.2 LTS.
- Render policy (GPU is spoken for — basalt holds ~20 GB of the 4090,
  ~650 MiB free): **Cycles is CPU-only, always** — set
  `scene.cycles.device = 'CPU'` in every Cycles scene, no GPU fallback even
  if VRAM looks free. EEVEE (GPU/Vulkan, fits the leftover headroom) stays
  at low defaults (720p, ~8 samples); QA/preview/critique renders at half
  resolution (`resolution_percentage = 50` or `--width 640`) unless full
  size is requested. Generated reference/turnaround images likewise:
  smallest size that reads.
- Render facts (verified 2026-12-18): EEVEE is GPU-only (Vulkan) — headless
  EEVEE works here via RTX 4090 + driver 620.85 (320x180/8-sample frame in
  ~4s). Blender 5.x engine enum is `'BLENDER_EEVEE'` — **not** the 4.2-era
  `'BLENDER_EEVEE_NEXT'` (it throws). `taa_render_samples` still valid on
  `scene.eevee`.