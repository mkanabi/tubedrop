#!/usr/bin/env python3
"""Tubedrop native messaging host.

Chrome starts this script and talks to it over stdin/stdout using the
native messaging protocol: every message is a 4-byte little-endian length
followed by that many bytes of UTF-8 JSON.

The actual downloading is done by yt-dlp, which keeps up with YouTube's
changes far better than anything that runs inside the browser.
"""

import json
import os
import platform
import shutil
import struct
import subprocess
import sys
import threading
import time
import traceback

VERSION = "1.0.0"

# Anything printed to stdout would corrupt the message stream, so keep the
# real stdout for messages and send every stray print to stderr.
_STDOUT = sys.stdout.buffer
_STDIN = sys.stdin.buffer
sys.stdout = sys.stderr

if os.name == "nt":
    import msvcrt

    msvcrt.setmode(_STDIN.fileno(), os.O_BINARY)
    msvcrt.setmode(_STDOUT.fileno(), os.O_BINARY)

_send_lock = threading.Lock()


def send(message):
    data = json.dumps(message, ensure_ascii=False).encode("utf-8")
    with _send_lock:
        _STDOUT.write(struct.pack("<I", len(data)))
        _STDOUT.write(data)
        _STDOUT.flush()


def receive():
    header = _STDIN.read(4)
    if len(header) < 4:
        return None
    (length,) = struct.unpack("<I", header)
    return json.loads(_STDIN.read(length).decode("utf-8"))


# ---------------------------------------------------------------- environment


def refresh_path():
    """Pick up tools (ffmpeg, deno) installed after Chrome was started.

    Chrome hands its own, possibly stale, PATH to this process. On Windows
    the up-to-date PATH lives in the registry, so merge it in.
    """
    extra = []
    if os.name == "nt":
        try:
            import winreg

            keys = [
                (winreg.HKEY_CURRENT_USER, r"Environment"),
                (
                    winreg.HKEY_LOCAL_MACHINE,
                    r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
                ),
            ]
            for root, sub in keys:
                try:
                    with winreg.OpenKey(root, sub) as key:
                        value, _ = winreg.QueryValueEx(key, "Path")
                        extra += os.path.expandvars(value).split(os.pathsep)
                except OSError:
                    pass
        except ImportError:
            pass
        local = os.environ.get("LOCALAPPDATA")
        if local:
            extra.append(os.path.join(local, "Microsoft", "WinGet", "Links"))
        extra.append(os.path.join(os.path.expanduser("~"), ".deno", "bin"))
    else:
        home = os.path.expanduser("~")
        extra += [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            os.path.join(home, ".deno", "bin"),
            os.path.join(home, ".local", "bin"),
        ]
    current = os.environ.get("PATH", "").split(os.pathsep)
    for entry in extra:
        if entry and entry not in current:
            current.append(entry)
    os.environ["PATH"] = os.pathsep.join(current)


def default_download_dir():
    home = os.path.expanduser("~")
    if os.name == "nt":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders",
            ) as key:
                downloads, _ = winreg.QueryValueEx(
                    key, "{374DE290-123F-4565-9164-39C4925E467B}"
                )
                return downloads
        except OSError:
            pass
    return os.path.join(home, "Downloads")


def ytdlp():
    try:
        import yt_dlp  # noqa: F401

        return yt_dlp
    except ImportError:
        return None


def status():
    yd = ytdlp()
    return {
        "type": "status",
        "version": VERSION,
        "python": platform.python_version(),
        "ytdlp": yd.version.__version__ if yd else None,
        "ffmpeg": shutil.which("ffmpeg") is not None,
        "jsRuntime": next(
            (name for name in ("deno", "node", "bun") if shutil.which(name)), None
        ),
        "downloadDir": default_download_dir(),
    }


# ------------------------------------------------------------------- yt-dlp


class _Logger:
    """Send yt-dlp's chatter to stderr, keep the last error for the user."""

    def __init__(self):
        self.last_error = None

    def debug(self, msg):
        pass

    def info(self, msg):
        pass

    def warning(self, msg):
        print("WARNING:", msg, file=sys.stderr)

    def error(self, msg):
        self.last_error = msg
        print("ERROR:", msg, file=sys.stderr)


def base_options(settings):
    opts = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "noplaylist": True,
        "logger": _Logger(),
        "windowsfilenames": True,
    }
    browser = (settings or {}).get("cookiesFromBrowser")
    if browser:
        opts["cookiesfrombrowser"] = (browser,)
    return opts


def clean_error(text):
    text = str(text or "Download failed")
    for marker in ("; please report this issue", " (caused by "):
        text = text.split(marker, 1)[0]
    if text.startswith("ERROR: "):
        text = text[7:]
    # Drop yt-dlp's "[youtube] abc123:" prefix.
    if text.startswith("[") and "] " in text:
        text = text.split("] ", 1)[1]
        if ": " in text[:20]:
            text = text.split(": ", 1)[1]
    text = text.strip()
    if ("Requested format is not available" in text or "Only images are available" in text) and not any(
        shutil.which(name) for name in ("deno", "node", "bun")
    ):
        text = (
            "Deno is missing, so yt-dlp can't read YouTube's formats. "
            "Click Install helper in Tubedrop's settings, then restart Chrome."
        )
    return text


def get_info(req_id, url, settings):
    yd = ytdlp()
    if not yd:
        send({"type": "info", "reqId": req_id, "error": "yt-dlp is not installed"})
        return
    try:
        with yd.YoutubeDL(base_options(settings)) as ydl:
            info = ydl.extract_info(url, download=False)
        duration = info.get("duration") or 0
        audio_size = 0
        heights = {}
        for f in info.get("formats") or []:
            size = f.get("filesize") or f.get("filesize_approx")
            if not size and f.get("tbr") and duration:
                size = int(f["tbr"] * 1000 / 8 * duration)
            if f.get("vcodec") == "none" and f.get("acodec") not in (None, "none"):
                audio_size = max(audio_size, size or 0)
            elif f.get("height") and f.get("vcodec") not in (None, "none"):
                h = f["height"]
                # The shorter side is the real "p" for vertical videos.
                if f.get("width"):
                    h = min(f["width"], f["height"])
                heights[h] = max(heights.get(h, 0), size or 0)
        qualities = [
            {"height": h, "size": (s + audio_size) if s else None}
            for h, s in sorted(heights.items(), reverse=True)
            if h >= 144
        ]
        send(
            {
                "type": "info",
                "reqId": req_id,
                "id": info.get("id"),
                "title": info.get("title"),
                "channel": info.get("channel") or info.get("uploader"),
                "duration": duration,
                "isLive": bool(info.get("is_live")),
                "qualities": qualities,
                "audioSize": audio_size or None,
            }
        )
    except Exception as exc:  # noqa: BLE001
        send({"type": "info", "reqId": req_id, "error": clean_error(exc)})


class Cancelled(Exception):
    pass


_jobs = {}
_jobs_lock = threading.Lock()


def build_download_options(job, settings, on_progress, on_postprocess):
    has_ffmpeg = shutil.which("ffmpeg") is not None
    folder = (settings or {}).get("downloadDir") or default_download_dir()
    if (settings or {}).get("subfolder", True):
        folder = os.path.join(folder, "Tubedrop")
    os.makedirs(folder, exist_ok=True)

    opts = base_options(settings)
    opts.update(
        {
            "paths": {"home": folder},
            "progress_hooks": [on_progress],
            "postprocessor_hooks": [on_postprocess],
            "overwrites": False,
            "continuedl": True,
            "retries": 5,
            "fragment_retries": 10,
            "concurrent_fragment_downloads": 4,
        }
    )

    kind = job.get("kind", "video")
    if kind == "audio":
        audio_format = job.get("audioFormat") or "mp3"
        opts["format"] = "ba[ext=m4a]/ba/b"
        opts["outtmpl"] = {"default": "%(title)s.%(ext)s"}
        if has_ffmpeg:
            opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": audio_format,
                    "preferredquality": "0" if audio_format == "mp3" else None,
                },
                {"key": "FFmpegMetadata", "add_metadata": True},
            ]
    else:
        height = job.get("height")
        # The height in the name keeps video files apart from each other and
        # from audio downloads of the same video.
        opts["outtmpl"] = {"default": "%(title)s (%(height&{}p|video)s).%(ext)s"}
        if has_ffmpeg:
            opts["format"] = "bv*+ba/b"
            # "res:720" means "the largest that is at most 720p".
            sort = ["vcodec:h264", "ext:mp4:m4a"] if job.get("compatible") else ["ext:mp4:m4a"]
            if height:
                sort = [f"res:{height}"] + sort
            opts["format_sort"] = sort
            opts["merge_output_format"] = "mp4"
            opts["postprocessors"] = [{"key": "FFmpegMetadata", "add_metadata": True}]
            if job.get("subtitles"):
                opts["writesubtitles"] = True
                opts["subtitleslangs"] = ["en.*", "-live_chat"]
                opts["postprocessors"].append(
                    {"key": "FFmpegEmbedSubtitle", "already_have_subtitle": False}
                )
        else:
            # Without ffmpeg, video and audio can't be merged, so only the
            # pre-merged formats (usually 360p) are available.
            opts["format"] = (
                f"b[height<={height}][ext=mp4]/b[ext=mp4]/b" if height else "b[ext=mp4]/b"
            )
    return opts


def run_download(job, settings):
    job_id = job["id"]
    yd = ytdlp()
    if not yd:
        send({"type": "error", "id": job_id, "message": "yt-dlp is not installed"})
        return

    cancel = threading.Event()
    with _jobs_lock:
        _jobs[job_id] = cancel

    state = {"last": 0.0, "files": set(), "stage": 0, "stages": 1}

    def on_progress(d):
        if cancel.is_set():
            raise Cancelled()
        name = d.get("filename")
        if name:
            state["files"].add(name)
        info = d.get("info_dict") or {}
        # Separate video and audio streams arrive one after the other.
        requested = info.get("requested_formats")
        if requested:
            state["stages"] = len(requested)
        if d["status"] == "finished":
            state["stage"] += 1
            return
        if d["status"] != "downloading":
            return
        now = time.monotonic()
        if now - state["last"] < 0.25:
            return
        state["last"] = now
        total = d.get("total_bytes") or d.get("total_bytes_estimate")
        done = d.get("downloaded_bytes") or 0
        part = (done / total) if total else 0
        stages = max(state["stages"], 1)
        percent = min(99.0, (min(state["stage"], stages - 1) + part) / stages * 100)
        msg = {"type": "progress", "id": job_id}
        if not state.get("titled") and info.get("title"):
            state["titled"] = True
            msg["title"] = info["title"]
        send(
            {
                **msg,
                "status": "downloading",
                "percent": round(percent, 1),
                "speed": d.get("speed"),
                "eta": d.get("eta"),
            }
        )

    def on_postprocess(d):
        if cancel.is_set():
            raise Cancelled()
        if d["status"] == "started":
            send({"type": "progress", "id": job_id, "status": "processing", "percent": 99})

    try:
        opts = build_download_options(job, settings, on_progress, on_postprocess)
        with yd.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(job["url"], download=True)
            if info.get("is_live"):
                raise RuntimeError("Live streams can't be downloaded while they're live")
        path = None
        downloads = info.get("requested_downloads") or []
        if downloads:
            path = downloads[-1].get("filepath")
        send(
            {
                "type": "done",
                "id": job_id,
                "path": path,
                "title": info.get("title"),
            }
        )
    except Exception as exc:  # noqa: BLE001
        if cancel.is_set() or isinstance(exc, Cancelled) or "Cancelled" in repr(exc):
            for name in state["files"]:
                for candidate in (name + ".part", name + ".ytdl", name):
                    try:
                        if candidate.endswith((".part", ".ytdl")) or not os.path.getsize(candidate):
                            os.remove(candidate)
                    except OSError:
                        pass
            send({"type": "cancelled", "id": job_id})
        else:
            traceback.print_exc()
            send({"type": "error", "id": job_id, "message": clean_error(exc)})
    finally:
        with _jobs_lock:
            _jobs.pop(job_id, None)


def reveal(path, select=True):
    if not path:
        return
    if not os.path.exists(path):
        path = os.path.dirname(path)
        select = False
    system = platform.system()
    if system == "Windows":
        if select:
            subprocess.Popen(["explorer", "/select,", os.path.normpath(path)])
        else:
            os.startfile(path)  # noqa: S606
    elif system == "Darwin":
        subprocess.Popen(["open", "-R", path] if select else ["open", path])
    else:
        subprocess.Popen(["xdg-open", os.path.dirname(path) if select else path])


# --------------------------------------------------------------------- main


def handle(message):
    kind = message.get("type")
    settings = message.get("settings") or {}
    if kind == "status":
        send(status())
    elif kind == "info":
        threading.Thread(
            target=get_info,
            args=(message.get("reqId"), message["url"], settings),
            daemon=True,
        ).start()
    elif kind == "download":
        threading.Thread(target=run_download, args=(message, settings), daemon=True).start()
    elif kind == "cancel":
        with _jobs_lock:
            event = _jobs.get(message.get("id"))
        if event:
            event.set()
    elif kind == "reveal":
        reveal(message.get("path"), select=True)
    elif kind == "open":
        reveal(message.get("path"), select=False)
    elif kind == "update":
        def do_update():
            try:
                subprocess.run(
                    [sys.executable, "-m", "pip", "install", "-U", "yt-dlp[default]"],
                    check=True,
                    capture_output=True,
                )
                send({"type": "updated", "ok": True})
            except Exception as exc:  # noqa: BLE001
                send({"type": "updated", "ok": False, "message": str(exc)})

        threading.Thread(target=do_update, daemon=True).start()


def main():
    refresh_path()
    while True:
        message = receive()
        if message is None:
            break
        try:
            handle(message)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            send({"type": "hostError", "message": str(exc)})


if __name__ == "__main__":
    main()
