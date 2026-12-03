"""Scenes of the demo video: narration text and what the browser does.

Each scene's `act` is given the page and the number of seconds its narration
lasts, and should fill roughly that long. Nothing here fakes a result: every
scene drives the real app on the real site.
"""

SITE = "https://one-atlas-hpju.atlassian.net"
PROJECT = "ITO"
CHANGES_JQL = (
    f"{SITE}/issues/?jql=project%20%3D%20{PROJECT}%20AND%20issuetype%20%3D%20%22%5BSystem%5D%20Change%22"
    "%20ORDER%20BY%20updated%20DESC"
)


def _pause(page, seconds):
    page.wait_for_timeout(int(max(seconds, 0) * 1000))


def _left(started, seconds, floor=5.0):
    """Time left in a scene once loading is done: the narration keeps running while pages load."""
    import time
    return max(seconds - (time.time() - started), floor)


def _now():
    import time
    return time.time()


def _scroll_into_view(page, locator, block="start"):
    locator.first.wait_for(state="attached", timeout=45_000)
    locator.first.evaluate("(el, block) => el.scrollIntoView({behavior: 'smooth', block})", block)


def _panel(page):
    """The production Change Evidence panel on an issue (the one without the DEV tag)."""
    headings = page.get_by_role("heading", name="Change Evidence")
    headings.first.wait_for(state="attached", timeout=45_000)
    count = headings.count()
    for i in range(count):
        if "DEV" not in (headings.nth(i).inner_text() or ""):
            return headings.nth(i)
    return headings.first


def _open_issue_panel(page, key):
    page.goto(f"{SITE}/browse/{key}", wait_until="domcontentloaded")
    page.get_by_role("heading", name="Change Evidence").first.wait_for(state="attached", timeout=60_000)
    # Wait for the assessment itself, not just the panel frame.
    page.get_by_text("Evidence score").first.wait_for(state="attached", timeout=60_000)


def _open_project_tab(page, tab):
    link = page.get_by_role("link", name="Change Evidence")
    if link.count() == 0:
        page.goto(f"{SITE}/jira/servicedesk/projects/{PROJECT}/queues", wait_until="domcontentloaded")
        link = page.get_by_role("link", name="Change Evidence")
    link.last.wait_for(state="visible", timeout=45_000)
    link.last.click()
    page.get_by_role("tab", name=tab).wait_for(state="visible", timeout=60_000)
    page.get_by_role("tab", name=tab).click()


def dismiss_popups(page):
    """Close Jira's own onboarding dialogs and spotlights so they do not cover the demo."""
    for _ in range(6):
        closed = False
        for name in ["Got it", "Done", "Skip", "Dismiss", "Close", "Not now", "Maybe later", "OK", "Next"]:
            try:
                button = page.get_by_role("button", name=name, exact=True)
                if button.count() > 0 and button.first.is_visible():
                    button.first.click(timeout=2000)
                    page.wait_for_timeout(600)
                    closed = True
                    break
            except Exception:
                continue
        if not closed:
            break
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)


def prepare(page):
    """Visit each screen once, off camera, so first-visit popups are gone before recording."""
    for url in [f"{SITE}/browse/ITO-9607", f"{SITE}/browse/ITO-9641", f"{SITE}/jira/servicedesk/projects/{PROJECT}/queues"]:
        page.goto(url, wait_until="domcontentloaded")
        # Jira's onboarding dialog shows up several seconds after the page does.
        for _ in range(10):
            page.wait_for_timeout(2000)
            dismiss_popups(page)


def problem(page, seconds):
    started = _now()
    # The project's own queue. (The site-wide issue search shows a "How we use Jira" dialog on every visit.)
    page.goto(f"{SITE}/jira/servicedesk/projects/{PROJECT}/queues", wait_until="domcontentloaded")
    page.get_by_text("change", exact=False).first.wait_for(timeout=60_000)
    dismiss_popups(page)
    rest = _left(started, seconds)
    _pause(page, rest * 0.5)
    page.mouse.move(900, 500)
    page.mouse.wheel(0, 300)
    _pause(page, rest * 0.5)


def one_change(page, seconds):
    started = _now()
    _open_issue_panel(page, "ITO-9607")
    _scroll_into_view(page, _panel(page))
    rest = _left(started, seconds, 16)
    _pause(page, rest * 0.25)
    # The timeline: who did what, in order, with the two steps that should not have happened in red.
    _scroll_into_view(page, page.get_by_text("What happened, in order"), "start")
    _pause(page, rest * 0.45)
    _scroll_into_view(page, page.get_by_text("Code peer-reviewed").first, "center")
    _pause(page, rest * 0.30)


def clean_change(page, seconds):
    started = _now()
    _open_issue_panel(page, "ITO-9641")
    _scroll_into_view(page, _panel(page))
    rest = _left(started, seconds, 10)
    _pause(page, rest * 0.4)
    _scroll_into_view(page, page.get_by_text("What happened, in order"), "start")
    _pause(page, rest * 0.6)


def project(page, seconds):
    started = _now()
    _open_project_tab(page, "Overview")
    # The default window (30 days) already holds both demo changes.
    page.get_by_text("went ahead without valid approval").first.wait_for(timeout=90_000)
    rest = _left(started, seconds, 10)
    _pause(page, rest * 0.45)
    _scroll_into_view(page, page.get_by_role("heading", name="Controls"))
    _pause(page, rest * 0.55)


def no_trust(page, seconds):
    page.get_by_role("tab", name="Samples").click()
    card = page.get_by_text("Evidence typed in by hand").first
    card.wait_for(timeout=60_000)
    _scroll_into_view(page, card, "start")
    _pause(page, seconds * 0.3)
    # The "Show controls" button that belongs to this sample is the fifth on the page.
    buttons = page.get_by_role("button", name="Show controls")
    if buttons.count() >= 4:
        buttons.nth(3).click()
    _pause(page, seconds * 0.3)
    _scroll_into_view(page, page.get_by_text("recorded by hand by").first, "center")
    _pause(page, seconds * 0.4)


def pipeline(page, seconds):
    page.get_by_role("tab", name="Pipeline").click()
    page.get_by_role("heading", name="Endpoint").wait_for(timeout=60_000)
    _pause(page, seconds * 0.4)
    _scroll_into_view(page, page.get_by_role("heading", name="Example step"))
    _pause(page, seconds * 0.6)


def report(page, seconds, report_url=None):
    started = _now()
    if not report_url:
        _pause(page, seconds)
        return
    page.goto(report_url, wait_until="domcontentloaded")
    page.get_by_role("heading", name="Summary").first.wait_for(timeout=60_000)
    rest = _left(started, seconds, 8)
    _pause(page, rest * 0.4)
    _scroll_into_view(page, page.get_by_role("heading", name="Exceptions").first)
    _pause(page, rest * 0.6)


def rovo(page, seconds):
    page.goto(f"{SITE}/browse/ITO-9607", wait_until="domcontentloaded")
    page.get_by_role("button", name="Ask Rovo").click()
    chat = _rovo_frame(page)
    # The chat input is a rich-text editor, not a plain text field.
    box = chat.locator('[contenteditable="true"]').last
    box.wait_for(state="visible", timeout=30_000)
    box.click()
    # Pick the agent from the selector at the top of the chat. (The @mention
    # list in the message box does not open reliably.)
    page.wait_for_timeout(2500)
    page.mouse.click(1262, 79)
    search = page.get_by_placeholder("Search agents")
    search.wait_for(state="visible", timeout=20_000)
    search.click()
    page.keyboard.type("Change Evidence", delay=90)
    _in_any_frame(page, "Change Evidence Auditor", 25).click()
    page.wait_for_timeout(3000)
    box = chat.locator('[contenteditable="true"]').last
    box.wait_for(state="visible", timeout=30_000)
    box.click()
    page.wait_for_timeout(1000)
    question = "Is this change audit-ready?"
    for attempt in range(3):
        page.keyboard.type(question, delay=45)
        page.wait_for_timeout(600)
        # The editor can drop the first keystrokes while it starts up.
        if question in (box.inner_text() or ""):
            break
        page.keyboard.press("Control+A")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(1200)
    # The agent's wording varies from run to run, so watch the chat itself:
    # the answer has arrived when the text has grown well past the question
    # and has then stopped changing.
    def chat_length():
        try:
            return len(chat.locator("body").inner_text())
        except Exception:
            return 0

    page.keyboard.press("Enter")
    asked = _now()
    page.wait_for_timeout(2500)
    baseline = chat_length()
    last, steady = baseline, 0
    for _ in range(300):
        page.wait_for_timeout(500)
        now_len = chat_length()
        steady = steady + 1 if now_len == last else 0
        last = now_len
        if now_len - baseline > 250 and steady >= 8:
            break
    else:
        raise RuntimeError("Rovo did not answer within 150 seconds.")
    page.wait_for_timeout(2000)
    # The wait while Rovo thinks is sped up in the final video; say where it was.
    return {"wait": (asked, _now())}


def closing(page, seconds):
    _pause(page, seconds + 1.5)


def _count_text(page, text):
    total = 0
    for frame in page.frames:
        try:
            total += frame.get_by_text(text, exact=False).count()
        except Exception:
            continue
    return total


def _in_any_frame(page, text, timeout_s, nth_last=False):
    """First visible element with this text in any frame (menus and replies render in portals or frames)."""
    for _ in range(timeout_s * 2):
        for frame in page.frames:
            try:
                matches = frame.get_by_text(text, exact=False)
                count = matches.count()
                order = range(count - 1, -1, -1) if nth_last else range(count)
                for i in order:
                    if matches.nth(i).is_visible():
                        return matches.nth(i)
            except Exception:
                continue
        page.wait_for_timeout(500)
    names = [f.url[:80] for f in page.frames]
    raise RuntimeError(f"'{text}' did not appear in any frame. Frames: {names}")


def _rovo_frame(page):
    """Rovo chat may render in the page or in a frame; find whichever holds its input."""
    for _ in range(60):
        for frame in page.frames:
            try:
                if frame.get_by_text("How can I help", exact=False).count() > 0 and frame.locator('[contenteditable="true"]').count() > 0:
                    return frame
            except Exception:
                continue
        page.wait_for_timeout(1000)
    raise RuntimeError("Rovo chat input was not found.")


SCENES = [
    {
        "id": "problem",
        "act": problem,
        "narration": (
            "Twice a year, an auditor picks thirty changes and asks five questions about each. "
            "Who approved it? Were they independent? Was it tested? When did it go live? "
            "And did approval come first? The answers are in Jira, but finding them takes days, "
            "months after anything could be fixed."
        ),
    },
    {
        "id": "one-change",
        "act": one_change,
        "narration": (
            "Change Evidence answers those questions on the issue itself. This change is not audit-ready. "
            "The timeline shows why. Mitch Davis raised it, and approved it himself. "
            "The pull request and the production deployment were not typed in by anyone. "
            "They come from GitHub, read through the Teamwork Graph. "
            "The pull request was merged with no second reviewer, and the change reached production with no independent approval. "
            "Every control shows its evidence, and the step that closes the gap."
        ),
    },
    {
        "id": "clean-change",
        "act": clean_change,
        "narration": (
            "And this is what good looks like. Approved by someone who did not build it. "
            "Tested, reported by the pipeline. Then deployed, reported by the Teamwork Graph. "
            "In that order. Audit-ready."
        ),
    },
    {
        "id": "project",
        "act": project,
        "narration": (
            "Across the project, one page shows where the process leaks. "
            "The red banner lists every change that went ahead without valid approval, "
            "and the table shows which control fails most often."
        ),
    },
    {
        "id": "no-trust",
        "act": no_trust,
        "narration": (
            "The app never takes anyone's word for it. Evidence recorded by hand is shown with who recorded it, "
            "and can never produce a clean pass. It produces: needs review. "
            "Approvals cannot be recorded at all. They only come from Jira."
        ),
    },
    {
        "id": "pipeline",
        "act": pipeline,
        "narration": (
            "Tools that do not report to Atlassian can send builds and deployments with one pipeline step. "
            "The token only works for its own project."
        ),
    },
    {
        "id": "report",
        "act": report,
        "narration": (
            "One click publishes the evidence to Confluence: the summary, the policy that was applied, "
            "the exceptions, and every change. That is what you hand the auditor."
        ),
    },
    {
        "id": "rovo",
        "act": rovo,
        "narration": (
            "The same checks are available to Rovo, and to any agent through the Atlassian M C P server. "
            "Here, the Change Evidence agent is asked about the first change. "
            "It calls the same check the panel uses, so an auditor asking in chat, "
            "and an engineer looking at the issue, cannot get two different answers."
        ),
    },
    {
        "id": "closing",
        "act": closing,
        "narration": (
            "Not audit-ready, an unauthorised change, and what to fix. "
            "Change Evidence: find the audit finding while there is still time to fix it."
        ),
    },
]
