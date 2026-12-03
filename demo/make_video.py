"""Build the demo video: narration (text-to-speech) + a real browser session.

    python demo/make_video.py login      open the browser profile once and sign in to Atlassian
    python demo/make_video.py narrate    generate one audio file per scene
    python demo/make_video.py record     drive the app and record the screen, timed to the narration
    python demo/make_video.py build      join video and narration into demo/out/change-evidence-demo.mp4
    python demo/make_video.py all        narrate + record + build

The browser profile in demo/.profile holds your Atlassian session. It is in
.gitignore and must never be committed or shared.
"""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROFILE = HERE / ".profile"
AUDIO = HERE / "audio"
RAW = HERE / "raw"
OUT = HERE / "out"
TIMELINE = HERE / "timeline.json"
SIZE = {"width": 1600, "height": 900}
VOICE = os.environ.get("DEMO_VOICE", "en-US-AndrewNeural")
GAP = 0.6  # silence between scenes, seconds

sys.path.insert(0, str(HERE))
from scenes import SCENES, SITE, prepare  # noqa: E402


def run(cmd):
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"command failed: {' '.join(map(str, cmd))}\n{result.stderr[-1500:]}")
    return result.stdout


def duration(path):
    out = run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)])
    return float(out.strip())


def launch(playwright, record):
    kwargs = dict(
        user_data_dir=str(PROFILE),
        channel="chrome",
        headless=False,
        viewport=SIZE,
        args=["--disable-blink-features=AutomationControlled", f"--window-size={SIZE['width']},{SIZE['height'] + 90}"],
    )
    if record:
        RAW.mkdir(exist_ok=True)
        kwargs.update(record_video_dir=str(RAW), record_video_size=SIZE)
    context = playwright.chromium.launch_persistent_context(**kwargs)
    # The site can be slow to answer; a short navigation timeout wastes a whole take.
    context.set_default_navigation_timeout(120_000)
    return context


def login():
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        context = launch(p, record=False)
        page = context.pages[0] if context.pages else context.new_page()
        page.goto(f"{SITE}/jira", wait_until="domcontentloaded")
        print("Sign in to Atlassian in the window that opened. This waits up to 10 minutes.")
        deadline = time.time() + 600
        while time.time() < deadline:
            if "atlassian.net/jira" in page.url and page.get_by_role("button", name="Ask Rovo").count() > 0:
                print("Signed in. The session is saved in demo/.profile.")
                context.close()
                return
            page.wait_for_timeout(2000)
        context.close()
        raise SystemExit("Timed out waiting for sign-in.")


def narrate():
    import asyncio
    import edge_tts

    AUDIO.mkdir(exist_ok=True)

    async def speak(text, path):
        await edge_tts.Communicate(text, VOICE, rate="-4%").save(str(path))

    durations = {}
    for scene in SCENES:
        path = AUDIO / f"{scene['id']}.mp3"
        # The speech service now and then returns nothing; a retry gets it.
        for attempt in range(5):
            try:
                asyncio.run(speak(scene["narration"], path))
                break
            except Exception as error:
                if attempt == 4:
                    raise
                print(f"  retrying {scene['id']} ({type(error).__name__})")
                time.sleep(3 * (attempt + 1))
        durations[scene["id"]] = round(duration(path), 2)
        print(f"{scene['id']:<18} {durations[scene['id']]:>6.2f}s")
    total = sum(durations.values()) + GAP * (len(SCENES) - 1)
    print(f"total narration with gaps: {total:.1f}s ({total / 60:.2f} min)")
    (AUDIO / "durations.json").write_text(json.dumps(durations, indent=2))


def record(report_url=None):
    from playwright.sync_api import sync_playwright

    durations = json.loads((AUDIO / "durations.json").read_text())
    for old in RAW.glob("*.webm") if RAW.exists() else []:
        old.unlink()

    with sync_playwright() as p:
        # Off camera: clear first-visit popups.
        warm = launch(p, record=False)
        prepare(warm.pages[0] if warm.pages else warm.new_page())
        warm.close()

        context = launch(p, record=True)
        page = context.pages[0] if context.pages else context.new_page()
        started = time.time()
        timeline = []
        waits = []
        only = [x for x in os.environ.get("DEMO_SCENES", "").split(",") if x]
        for scene in SCENES:
            if only and scene["id"] not in only:
                continue
            scene_start = time.time() - started
            need = durations[scene["id"]]
            print(f"scene {scene['id']} at {scene_start:.1f}s (narration {need:.1f}s)")
            try:
                if scene["id"] == "report":
                    result = scene["act"](page, need, report_url)
                else:
                    result = scene["act"](page, need)
                if isinstance(result, dict) and "wait" in result:
                    a, b = result["wait"]
                    waits.append({"from": round(a - started + 2.0, 2), "to": round(b - started - 0.5, 2)})
            except Exception:
                # Keep what the browser looked like when a scene got stuck.
                page.screenshot(path=str(HERE / f"stuck-{scene['id']}.png"))
                context.close()
                raise
            used = time.time() - started - scene_start
            # Loading may have taken longer than planned; never shorter than the narration.
            if used < need + GAP:
                page.wait_for_timeout(int((need + GAP - used) * 1000))
            timeline.append({"id": scene["id"], "start": round(scene_start, 2), "narration": need})
        page.wait_for_timeout(1500)
        video = page.video
        context.close()
        path = Path(video.path())
    TIMELINE.write_text(json.dumps({"video": str(path), "scenes": timeline, "waits": waits}, indent=2))
    print(f"recorded {path.name}, {duration(path):.1f}s")


SPEED_WAIT = 12  # Rovo thinking
SPEED_IDLE = 2   # a scene still on screen after its narration has ended
SPEED_SETUP = 5  # opening the chat and typing the question, once the narration for it has finished


def speed_segments(data):
    """Stretches of footage with nothing to say over them, and how much to speed each up."""
    segments = []
    wait = next((w for w in data.get("waits", []) if w["to"] - w["from"] > 6), None)
    if wait:
        rovo = next((s for s in data["scenes"] if s["id"] == "rovo"), None)
        if rovo:
            # From the end of that scene's narration until just before the question is sent.
            a, b = rovo["start"] + rovo["narration"] + 0.8, wait["from"] - 3.0
            if b - a > 6:
                segments.append({"from": round(a, 2), "to": round(b, 2), "speed": SPEED_SETUP})
        segments.append({"from": wait["from"], "to": wait["to"], "speed": SPEED_WAIT})
    # Elsewhere a scene outlasts its narration when the page was slow to load.
    # Keep that footage, since it is where the result is on screen, but move through it faster.
    scenes = data["scenes"]
    for scene, following in zip(scenes, scenes[1:]):
        if scene["id"] == "rovo":
            continue
        a, b = scene["start"] + scene["narration"] + 1.5, following["start"] - 0.3
        if b - a > 4:
            segments.append({"from": round(a, 2), "to": round(b, 2), "speed": SPEED_IDLE})
    return sorted(segments, key=lambda seg: seg["from"])


STILL = HERE / "mcp-proof.png"  # a real screenshot of an external MCP client calling the app
STILL_NARRATION = (
    "And this is an external client. Claude Code connects to the app's M C P endpoint, "
    "calls the same tool, and gets the same answer: not audit-ready, five controls failing."
)


def splice_still(target, at):
    """Insert the screenshot, with its own narration, into the built video at `at` seconds."""
    import asyncio
    import edge_tts

    voice = AUDIO / "mcp.mp3"
    if not voice.exists():
        for attempt in range(5):
            try:
                asyncio.run(edge_tts.Communicate(STILL_NARRATION, VOICE, rate="-4%").save(str(voice)))
                break
            except Exception:
                if attempt == 4:
                    raise
                time.sleep(3 * (attempt + 1))
    hold = duration(voice) + 1.4
    base = target.with_name("base.mp4")
    target.replace(base)
    w, h = SIZE["width"], SIZE["height"]
    filters = [
        f"[0:v]trim=0:{at},setpts=PTS-STARTPTS[v0]",
        f"[0:a]atrim=0:{at},asetpts=PTS-STARTPTS[a0]",
        # The top of the screenshot: the question, the tool call and the start of the answer.
        f"[1:v]crop=iw:ih*0.72:0:0,scale=-2:{h},pad={w}:{h}:(ow-iw)/2:0:color=0x1e1e1e,setsar=1,fps=30,format=yuv420p[v1]",
        f"[2:a]adelay=500:all=1,apad=whole_dur={hold},atrim=0:{hold},aresample=44100,aformat=channel_layouts=stereo[a1]",
        f"[0:v]trim={at},setpts=PTS-STARTPTS[v2]",
        f"[0:a]atrim={at},asetpts=PTS-STARTPTS[a2]",
        "[0:a]anull[unused]",
    ]
    filters = filters[:-1]
    filters.append("[a0]aresample=44100,aformat=channel_layouts=stereo[b0];[a2]aresample=44100,aformat=channel_layouts=stereo[b2]")
    filters.append("[v0][b0][v1][a1][v2][b2]concat=n=3:v=1:a=1[vout][aout]")
    run([
        "ffmpeg", "-y", "-i", str(base), "-loop", "1", "-t", str(hold), "-i", str(STILL), "-i", str(voice),
        "-filter_complex", ";".join(filters), "-map", "[vout]", "-map", "[aout]",
        "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", "30",
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(target),
    ])
    base.unlink()
    print(f"inserted the MCP screenshot at {at:.1f}s for {hold:.1f}s")


def build():
    data = json.loads(TIMELINE.read_text())
    OUT.mkdir(exist_ok=True)
    target = OUT / "change-evidence-demo.mp4"
    cmd = ["ffmpeg", "-y", "-i", data["video"]]
    filters = []
    segments = speed_segments(data)

    if segments:
        pieces = []
        cursor = 0.0
        for n, seg in enumerate(segments):
            filters.append(f"[0:v]trim={cursor}:{seg['from']},setpts=PTS-STARTPTS[n{n}]")
            filters.append(f"[0:v]trim={seg['from']}:{seg['to']},setpts=(PTS-STARTPTS)/{seg['speed']}[f{n}]")
            pieces += [f"[n{n}]", f"[f{n}]"]
            cursor = seg["to"]
        filters.append(f"[0:v]trim={cursor},setpts=PTS-STARTPTS[tail]")
        pieces.append("[tail]")
        filters.append(f"{''.join(pieces)}concat=n={len(pieces)}:v=1:a=0[vout]")
        video_map = "[vout]"
    else:
        video_map = "0:v"

    def shifted(t):
        """Where a moment in the raw recording lands once the fast stretches are shortened."""
        saved = 0.0
        for seg in segments:
            if t >= seg["to"]:
                saved += (seg["to"] - seg["from"]) * (1 - 1 / seg["speed"])
            elif t > seg["from"]:
                saved += (t - seg["from"]) * (1 - 1 / seg["speed"])
        return t - saved

    labels = []
    for i, scene in enumerate(data["scenes"], start=1):
        cmd += ["-i", str(AUDIO / f"{scene['id']}.mp3")]
        delay = int(shifted(scene["start"]) * 1000) + 400
        filters.append(f"[{i}:a]adelay={delay}:all=1[a{i}]")
        labels.append(f"[a{i}]")
    filters.append(f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0[aout]")
    cmd += [
        "-filter_complex", ";".join(filters),
        "-map", video_map, "-map", "[aout]",
        "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", "30",
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
        str(target),
    ]
    run(cmd)
    closing = next((sc for sc in data["scenes"] if sc["id"] == "closing"), None)
    if STILL.exists() and closing:
        splice_still(target, shifted(closing["start"]))
    length = duration(target)
    print(f"built {target} ({length:.1f}s, {target.stat().st_size / 1e6:.1f} MB)")
    for seg in segments:
        print(f"sped up {seg['to'] - seg['from']:.0f}s of footage by {seg['speed']}x")
    if length >= 300:
        print("WARNING: the video is 5 minutes or longer; Codegeist judges are not required to watch past 5:00.")


if __name__ == "__main__":
    step = sys.argv[1] if len(sys.argv) > 1 else "help"
    report = os.environ.get("DEMO_REPORT_URL")
    if step == "login":
        login()
    elif step == "narrate":
        narrate()
    elif step == "record":
        record(report)
    elif step == "build":
        build()
    elif step == "all":
        narrate()
        record(report)
        build()
    else:
        print(__doc__)
