# Paopaocat Film Studio

A DSH sidebar plugin that puts the whole "image → video → short drama / narration / covers / prompts" production line into one overlay panel, and bundles the full Oh Story skill set for short drama, web novels, video recap and novel-to-game work.

**One honest note up front:** the package ships **no API keys**. It contains only a model catalog and vendor endpoint defaults. You obtain a key from each vendor, put it into the panel's model config, DSH credentials, or your local `.env`, and the host process reads it. The browser never sees a key.

- Requires DSH `^0.3.0-rc.2` (tested locally on `0.3.0-rc.2`; CI runs host-side compatibility checks for `0.3.0-rc.2` / `0.3.0-rc.3` / `0.3.0-rc.4`).
- Some tabs need local `ffmpeg` / `ffprobe` and a CJK font (drama composition, subtitle burn-in, narration). When missing, the panel says exactly what is missing.

---

## Three steps

### 1. Install

```bash
dsh plugin --profile web add dsh-agnes-studio
```

`dsh plugin` installs into the profile directory and keeps the `dsh-agnes-studio` entry in `dsh.profile.bundles`. Restart DSH afterwards (the host half changed), then refresh the browser page.

The older manual route (what this repository's README has actually been tested with, still valid where the `dsh plugin` CLI is unavailable):

```bash
cd /dsh/profiles/web
npm install dsh-agnes-studio
# then add "dsh-agnes-studio" to dsh.profile.bundles in that package.json yourself
# if the profile still lists "@oh-story/dsh": remove it from bundles and dependencies
# (its capabilities are bundled here; leaving it in registers the skills twice)
```

### 2. Configure a key

At least one vendor key is required, otherwise every model in the dropdown is greyed out. The variable name is the uppercased vendor name plus `_API_KEY`. Three places, highest priority first:

1. Panel → Settings → vendor credentials: type it, save, press Test. It is stored in `model-config.json` under the data directory (`DSH_AGNES_STUDIO_CONFIG` overrides the path) and takes effect **immediately, without restarting**.
2. DSH settings / credentials: `AGNES_API_KEY`, `DEEPSEEK_API_KEY`, `QWEN_API_KEY`, `DOUBAO_API_KEY`, `MINIMAX_API_KEY`.
3. Local `.env` (`$DSH_HOME/.env` or the startup directory), same names. A `.env` file is read **once at DSH startup**, so restart the process after editing it.

Configuration and every generated artifact live under one data root, resolved in this order: `DSH_AGNES_STUDIO_DATA` → `$DSH_PROFILE_DIR/agnes-studio` → `$DSH_HOME/agnes-studio` → `~/.dsh-agnes-studio` (falling back to `/tmp/dsh-agnes-studio` only when none of those is available). Since 1.4.0 the default data root is no longer `/tmp/dsh-agnes-studio`: on first use the old data is copied over (idempotently, with a migration marker) and the **old directory is kept, never deleted**; the Settings page shows the current data directory and its size.

Where to obtain each key is in the next section; recovery steps are at the end.

### 3. Verify

1. Click "🎬 Paopaocat Film Studio" in the sidebar. The panel opens as an overlay and the conversation stays usable.
2. Open Settings → "默认模型（按用途）". The header reads `可选模型：可用 N 个、未配置 Key M 个（已置灰）`.
3. Press "刷新模型列表": configured vendors raise N and lower M.
4. Switch to Image, describe a picture, generate. A returned image proves the whole path works — key, host proxy, vendor endpoint. Video, drama and narration reuse the same path.

---

## Tabs

The bottom navigation has **17 entries** — 7 permanent items plus a "More" popover — made up of **16 feature pages and 1 settings page**.

| Tab | In one sentence |
|---|---|
| 🎨 Image | Text-to-image, image-to-image and multi-image composition at 1K–4K sizes. |
| 🎬 Video | Text-to-video and image-to-video (first-frame control, multimodal reference), 4–12 seconds. |
| ✍️ Studio | The Oh Story "workspace → project → step-by-step creation" flow as a GUI: detect existing projects, mark the next step, send a context-rich prompt into the current session. |
| 📖 Drama | Import a script → generate a storyboard → generate every shot for real → one-click composition (optional burned-in Chinese subtitles). |
| 🎬 Background video | Upload a voice track or manuscript → auto scene split → character stills and anchors → storyboard and contact sheets → final cut review. |
| 🎵 MTV | Music plus a character, through five steps (score → design → storyboard → video → compose) into a full music video. |
| 📖 Novel tools | Split a long novel into episodes; the output feeds later steps such as de-AI polish. |
| 🧰 Toolbox | Two utilities: video-link download (vidbee) and text-to-speech. |
| 🎬 Video parsing | Scene splitting and keyframe extraction, turned into reusable visual prompts. |
| 📱 WeChat | Draft articles inside the panel; AppID / AppSecret stay on this machine and the secret is never echoed in plain text. |
| 🕸 Canvas | Node canvas: drag to pan, scroll to zoom, wire nodes; link an image node into a video node to use it as a reference. |
| 🎙 Narration | Manuscript → segmentation → TTS → visuals → subtitles → final video (needs `MIMO_API_KEY`). |
| 📕 Cover | Upload TXT/DOCX or type a title, pick a style, get a cover with title and byline. |
| ✨ Prompts | Pick an expert type and expand a Chinese idea into Chinese and English prompts. |
| 🔁 Reverse prompt | Upload an image or video and reverse-engineer a prompt for other generation models (Veo / Kling / Wan / Midjourney / FLUX and more). |
| 🗂 Library | Cross-page overview of generated images / videos / subtitles / copy, with tags, notes, source filters, smart collections and a size dashboard. |
| ⚙ Settings | Vendor keys and endpoints, custom models, per-purpose defaults, and a read-only view of models already configured in DSH. |

> Bottom navigation: 7 permanent items (Image / Video / Drama / Narration / Canvas / Library / Settings) plus a "More" popover (Studio / Background video / MTV / Novel tools / Toolbox / Video parsing / WeChat / Cover / Prompts / Reverse prompt). The title-bar 🪟 button cycles the panel size; ✕ / Esc closes it.

---

## Where each vendor key comes from

| Vendor | Variable | Where to get it | Notes |
|---|---|---|---|
| Agnes | `AGNES_API_KEY` | Sign up at <https://platform.agnes-ai.cn>, then create a key in the console | Free quota for image / video; 2.5 and 3.0 share one platform key |
| DeepSeek | `DEEPSEEK_API_KEY` | DeepSeek platform `platform.deepseek.com` → API keys | Text models |
| Qwen (Alibaba Bailian) | `QWEN_API_KEY` | Bailian console `bailian.console.aliyun.com` | OpenAI-compatible |
| Doubao (Volcengine Ark) | `DOUBAO_API_KEY` | Ark console `console.volcengine.com/ark` | Enable the model in Ark first |
| MiniMax | `MINIMAX_API_KEY` | MiniMax platform `platform.minimaxi.com` | — |
| Ollama | none | Just keep `11434` running locally | Usable immediately |
| MiMo (narration TTS only) | `MIMO_API_KEY` | Obtain it from the Xiaomi MiMo platform yourself | Not in the panel's vendor list yet; configure it through DSH credentials or `.env` |

Endpoints default to the official addresses in `src/vendors.ts`. To use a relay or self-hosted endpoint, either change that vendor's Base URL under Settings → vendor credentials, or add a custom model with its own baseUrl and key under Settings → custom models.

---

## Recovery guidance

The four evidence fields in the community manifest (install, failure isolation, hot reload, remove) are currently marked "evidence pending"; there is no public recording to link. The steps below are the practical way back from a failure, derived from the code and local testing.

- **Installed but no sidebar entry / will not open**: check that `dsh.profile.bundles` lists `dsh-agnes-studio`, then restart DSH. Historically this was a client injection mismatch: Cordis does not run `apply()` when an injected service is missing, and it does not error either. Since v1.1.3 services are resolved on demand with a degraded path; if it still will not open, look for warnings starting with `dsh-agnes-studio` in the browser console.
- **Settings says the endpoint is not ready (404 / not ready)**: the host half was not restarted. Host-side code under `lib/` requires a DSH restart; client-only changes just need a page refresh.
- **Every vendor shows "not configured"**: check in order — is the name exactly `VENDOR_API_KEY` (underscore, never a hyphen)? Is the `.env` in `$DSH_HOME` or the startup directory? Is an older same-name system variable taking priority? Was DSH fully restarted? Typing the key directly into the panel needs no restart, so try that first to tell a bad key from a bad read path.
- **One model returns 401 / 404**: 401 usually means an invalid or expired key (recreate it in the console); 404 usually means the wrong endpoint or model name — the plugin calls each vendor's official endpoint by default, so when you go through a relay, change that vendor's Base URL under Settings → vendor credentials too.
- **A run fails halfway (drama / background video / MTV / narration)**: task state stays in the panel, so re-run only the failed shot or step instead of the whole piece. Missing ffmpeg or a CJK font is reported explicitly rather than producing a broken file.
- **Uninstall and rollback**: `dsh plugin --profile web remove dsh-agnes-studio` (removes both the dependency and the bundle layer), restart DSH, refresh the page. Uninstalling does **not** delete the data directory: the configuration (`model-config.json`) and every generated artifact stay under the data root (usually `$DSH_PROFILE_DIR/agnes-studio` or `$DSH_HOME/agnes-studio`, or `~/.dsh-agnes-studio` when neither host variable is set). Delete that `agnes-studio` directory manually once you are sure you do not need it; the pre-1.4.0 `/tmp/dsh-agnes-studio` directory can be removed too if it is still around. To keep the plugin and only reset configuration, delete `model-config.json` in the data directory (or the file `DSH_AGNES_STUDIO_CONFIG` points to). Canvas nodes live in browser localStorage; clearing site data removes them.

For a step-by-step diagnosis prompt, see [agnes-key-troubleshooting.md](agnes-key-troubleshooting.md) in the same directory (paste the whole block to the DSH assistant and it will inspect and fix the setup itself).
