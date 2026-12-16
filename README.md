<p align="center">
  <img src="extension/icons/icon128.png" width="88" alt="Tubedrop logo">
</p>

<h1 align="center">Tubedrop</h1>

<p align="center">
  <b>A Download button that lives inside YouTube.</b><br>
  Pick a quality, watch the progress in the button, open the file. Works on videos and Shorts.
</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/github/v/release/mkanabi/tubedrop?label=download&color=ff0033" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white" alt="Manifest V3">
  <img src="https://img.shields.io/badge/powered%20by-yt--dlp-red" alt="Powered by yt-dlp">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/mkanabi/tubedrop" alt="MIT license"></a>
</p>

<p align="center">
  <img src="docs/demo.webp" width="720" alt="Clicking Download under a YouTube video, choosing 1080p, and watching the progress fill the button until it says Downloaded">
</p>

Tubedrop adds a **Download** button to YouTube's own interface, right next to Like and Share. It matches YouTube's look in light and dark mode, lists every real quality with its file size, and shows progress right inside the button. Under the hood, a small local helper uses [yt-dlp](https://github.com/yt-dlp/yt-dlp), so it keeps working when YouTube changes things.

## Quick start

1. **[Download the latest release](../../releases/latest)** and unzip it somewhere permanent.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `extension` folder.
3. On the settings page that opens, click **Install helper**. That's it: open any YouTube video and press **Download**.

Works in Chrome, Edge, Brave and other Chromium browsers on Windows, macOS and Linux.

## Features

- **Feels like part of YouTube.** The button sits in the action row under the video, and in the side bar on Shorts. It uses YouTube's shapes, fonts and colours in both light and dark mode.
- **Every quality the video has.** The menu lists each real resolution (4K, 1440p, 1080p, 720p…) with the file size next to it, plus audio-only as **MP3** or **M4A**.
- **Progress where you're looking.** The button fills up as it downloads and shows the percentage. The menu shows speed and time left, with a Cancel link.
- **One click to the file.** When it's done, a toast offers **Show in folder**, and the menu offers **Open file**.
- **Remembers your choice.** Your last pick is tagged *last used* so repeat downloads are one click.
- **Keyboard friendly.** `Alt+Shift+D` opens the menu, arrow keys move through it, `Esc` closes it.
- **Right-click downloads.** Right-click any YouTube link (or the page itself) and choose *Download video* or *Download audio only*.
- **Download list in the toolbar.** The extension popup lists recent downloads with progress, Open, Folder and Retry.
- **Hides YouTube's Premium-only Download button**, so you're not left with two (you can turn this off).
- **Keeps up with YouTube.** Downloading is done by [yt-dlp](https://github.com/yt-dlp/yt-dlp), and the settings page has an *Update yt-dlp* button for when YouTube changes something.

## How it works

YouTube protects its video streams with signatures and tokens that change often, so an extension can't reliably download them by itself. Tubedrop splits the work in two:

```
 YouTube tab                   Chrome extension                 Your computer
┌──────────────┐  messages  ┌───────────────────┐  native   ┌────────────────────┐
│ content.js   │ ─────────▶ │ background.js     │ messaging │ tubedrop_host.py   │
│ button, menu │ ◀───────── │ downloads, state  │ ◀───────▶ │ yt-dlp + ffmpeg    │
└──────────────┘  progress  └───────────────────┘   (JSON)  └────────────────────┘
```

1. **The extension** (`extension/`) draws the button and menu, tracks downloads, and talks to the helper through Chrome's [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) API.
2. **The helper** (`extension/helper/`) is a small Python program that Chrome starts on demand. It uses yt-dlp to read the available formats and download them, and ffmpeg to merge video and audio or convert to MP3. It streams progress back to the extension as JSON.

## Install in detail

Tubedrop isn't on the Chrome Web Store, because the store doesn't allow YouTube downloaders. You install it from this repository instead. It takes about two minutes.

### 1. Get the files

Download the latest release ZIP from the [Releases page](../../releases), or click **Code → Download ZIP**, and unzip it somewhere permanent (for example `Documents\tubedrop`). Chrome loads the extension from this folder, so don't delete it afterwards.

### 2. Load the extension

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder.

The settings page opens on its own.

### 3. Install the helper

The settings page shows **Install helper**. Click it:

- **Windows:** Chrome asks whether to keep `Tubedrop-Setup.cmd`. Choose **Keep**, and **Run** if Windows asks. A setup window installs everything, and the settings page turns green by itself when it's done.
- **macOS / Linux:** the button downloads `tubedrop-setup.sh` and shows a one-line command to paste into a terminal.

The installer is built on the spot from the files inside the extension, with your extension's ID filled in. It:

- finds Python 3.9 or newer (on Windows it installs it with `winget` if it's missing),
- creates a private Python environment and installs yt-dlp into it, so nothing else on your system is touched,
- registers the helper with Chrome, Edge, Brave and Chromium for your user account (no admin rights needed),
- installs **ffmpeg** and **Deno** with `winget` on Windows, or tells you the command on macOS and Linux.

Prefer doing it by hand? Run `extension\helper\install.cmd` (Windows) or `bash extension/helper/install.sh`.

> **Why ffmpeg and Deno?** YouTube serves HD video and audio as separate streams; ffmpeg joins them and makes MP3s. Without it, videos are limited to 360p. yt-dlp uses Deno to solve YouTube's JavaScript challenges; without it some videos may fail.

## Use it

- Open any video and click **Download** under it, or press `Alt+Shift+D`.
- On Shorts, the **Download** button is in the column next to the video, under Share.
- Click the Tubedrop icon in the toolbar to see all recent downloads.

Files go to `Downloads\Tubedrop` by default.

## Settings

| Setting | What it does |
| --- | --- |
| Save to folder | Where files go. Empty means your Downloads folder. |
| Tubedrop subfolder | Keeps downloads together in a `Tubedrop` folder. |
| Quality / audio format for right-click | Used by the right-click menu, which doesn't ask. |
| Prefer H.264 | Picks the most compatible codec, for older TVs and editors. |
| Embed English subtitles | Adds subtitles to the MP4 when the video has them. |
| Hide YouTube's Premium Download button | Removes the duplicate button. |
| Check qualities as soon as a video opens | Makes the menu open instantly with real sizes. |
| Use sign-in cookies from | For age-restricted or members-only videos. Firefox works best; recent Chrome versions encrypt their cookies so other programs can't read them. |

## Troubleshooting

| Problem | Fix |
| --- | --- |
| *Helper not installed* | Press **Install helper** on the settings page again. If the setup window showed an error, it says what to fix. |
| A video fails with *Sign in to confirm you're not a bot* | Set **Use sign-in cookies from** to a browser where you're signed in to YouTube. |
| Downloads stopped working for every video | YouTube changed something. Press **Update yt-dlp** on the settings page. |
| Video is only 360p | Install ffmpeg (`winget install Gyan.FFmpeg`, `brew install ffmpeg` or `sudo apt install ffmpeg`). |
| The button doesn't show up | Reload the YouTube tab. If YouTube changed its layout, please open an issue. |

To remove the helper, run `extension\helper\uninstall.cmd` (Windows) or `bash extension/helper/uninstall.sh`.

## Project layout

```
extension/
  manifest.json      Manifest V3, fixed extension ID so the helper can trust it
  content.js/.css    Button, menu and toasts injected into YouTube
  background.js      Service worker: native messaging, download state, context menu, shortcut
  popup.*            Toolbar popup with the download list
  options.*          Settings and helper setup page
  setup.js           Builds the one-click installer from the bundled helper files
  helper/
    tubedrop_host.py Native messaging host built on yt-dlp
    install.*        Installers for Windows (PowerShell) and macOS/Linux (bash)
    uninstall.*      Removes the helper and its registration
```

### Helper protocol

Every message is a 4-byte little-endian length followed by UTF-8 JSON.

| From extension | Reply from helper |
| --- | --- |
| `{"type":"status"}` | `{"type":"status","ytdlp":"…","ffmpeg":true,"jsRuntime":"deno",…}` |
| `{"type":"info","reqId":1,"url":"…"}` | `{"type":"info","reqId":1,"title":"…","qualities":[{"height":1080,"size":…}],…}` |
| `{"type":"download","id":"…","url":"…","kind":"video","height":720}` | a stream of `progress` messages, then `done` with the file path, or `error` / `cancelled` |
| `{"type":"cancel","id":"…"}` | `cancelled` for that download |
| `{"type":"reveal","path":"…"}` / `{"type":"open","path":"…"}` | opens the folder or the file |
| `{"type":"update"}` | `{"type":"updated","ok":true}` after upgrading yt-dlp |

## Please download responsibly

Tubedrop is for personal use: saving your own uploads, videos under a Creative Commons licence, or content you otherwise have the right to download. Downloading may go against YouTube's Terms of Service, and re-uploading other people's videos can break copyright law. Support the creators you watch.

## License

[MIT](LICENSE). The demo uses *Big Buck Bunny* by the Blender Foundation ([CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)).
