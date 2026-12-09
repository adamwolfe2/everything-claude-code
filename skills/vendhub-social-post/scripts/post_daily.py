#!/usr/bin/env python3
"""Post today's APPROVED VendHub Studio social posts through browser-harness.

Studio (mkt_posts on the marketing DB) is the only source of truth:
a row posts only if scheduled_for = today (America/Los_Angeles; X: up to 7 days late, one per 2.5 hours),
status = 'approved', posted_url is empty, and its channel is enabled
in ~/.config/vendhub-social/config.json. Every platform checks the
logged-in account before posting and aborts on a mismatch.

Usage:
  post_daily.py              dry run: show what would post, check accounts
  post_daily.py --live       post for real (enabled channels only)
  post_daily.py --date 2026-12-01
  post_daily.py install      load the daily launchd job (runs --live)
  post_daily.py uninstall    unload it
  post_daily.py --self-test
"""
import argparse, datetime, fcntl, json, os, re, subprocess, sys, time, urllib.request
from zoneinfo import ZoneInfo

HOME = os.path.expanduser("~")
CONFIG = f"{HOME}/.config/vendhub-social/config.json"
LOG = f"{HOME}/Library/Logs/vendhub-social.log"
WORK = "/tmp/vendhub-social"
BH = f"{HOME}/.local/bin/browser-harness"
ENV_FILE = f"{HOME}/vendhub-website/.env.local"  # marketing DB (Studio)
PLIST = f"{HOME}/Library/LaunchAgents/com.adamwolfe.vendhub-social-post.plist"
PREFLIGHT_PLIST = f"{HOME}/Library/LaunchAgents/com.adamwolfe.vendhub-social-preflight.plist"
# A Chrome of its own, so other sessions driving Adam's Chrome can never steal the tab mid-post.
CHROME_DIR = f"{HOME}/.config/vendhub-social/chrome"
CDP_PORT = 9333
ATTEMPTS = f"{HOME}/.config/vendhub-social/attempts"  # <row id> = the publish click happened
LAST_RUN = (17, 30)  # after run_at, every 30 min until here: late approvals and never-clicked rows post, clicked rows are only looked up


def run_times(hour, minute):
    """(9, 30) -> [(9, 30), (10, 0), ... (17, 30)]"""
    return [divmod(t, 60) for t in range(hour * 60 + minute, LAST_RUN[0] * 60 + LAST_RUN[1] + 1, 30)]
LOGIN_URLS = ["https://x.com/login", "https://www.linkedin.com/login", "https://www.instagram.com/accounts/login/",
              "https://www.facebook.com/login", "https://studio.youtube.com/"]
SUPPORTED = ("x", "linkedin", "instagram", "facebook", "youtube")
DEFAULT_CONFIG = {
    "enabled": {"x": False, "linkedin": False, "instagram": False, "facebook": False, "youtube": False},
    "accounts": {"x": "vendhubhq", "linkedin_company_id": "144152743",
                 "linkedin_company_name": "VendHub", "instagram": "vendhubai",
                 "facebook_page_id": "61596965406793", "facebook_page_name": "VendHub",
                 "youtube_channel_id": "UCkXNRIHtaX4CRucOZXIbsiQ", "youtube_channel_name": "VendHub"},
    "default_link": "https://www.vendhubhq.com",
    "run_at": {"hour": 9, "minute": 30},
}


def log(msg):
    line = f"{datetime.datetime.now().isoformat(timespec='seconds')} {msg}"
    print(line)
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, "a") as f:
        f.write(line + "\n")


def notify(msg):
    subprocess.run(["osascript", "-e", f'display notification {json.dumps(msg)} with title "VendHub social"'],
                   check=False)


def load_config():
    if not os.path.exists(CONFIG):
        os.makedirs(os.path.dirname(CONFIG), exist_ok=True)
        with open(CONFIG, "w") as f:
            json.dump(DEFAULT_CONFIG, f, indent=2)
    with open(CONFIG) as f:
        return json.load(f)


def studio_creds():
    url, key = os.environ.get("STUDIO_SUPABASE_URL"), os.environ.get("STUDIO_SUPABASE_KEY")
    if not (url and key) and os.path.exists(ENV_FILE):
        env = dict(re.findall(r'^([A-Z_]+)="?([^"\n]*)"?$', open(ENV_FILE).read(), re.M))
        url, key = env.get("NEXT_PUBLIC_SUPABASE_URL"), env.get("SUPABASE_SERVICE_ROLE_KEY")
    if not (url and key):
        raise SystemExit("No Studio DB credentials (STUDIO_SUPABASE_URL/KEY or ~/vendhub-website/.env.local)")
    return url.rstrip("/"), key


def rest(method, path, body=None):
    url, key = studio_creds()
    req = urllib.request.Request(f"{url}/rest/v1/{path}", method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"apikey": key, "Authorization": f"Bearer {key}",
                                          "Content-Type": "application/json", "Prefer": "return=representation"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


ROW_COLS = "select=id,channel,title,hook,body,cta,hashtags,link_url,asset_urls,notes,sample_comments,scheduled_for"
# Adam 12-08: X several times a day. Approved X posts missed while signed out (or the Mac was off) still go out,
# oldest first, up to X_CATCHUP_DAYS late; X discounts posts close together, so one X post per X_GAP_HOURS.
X_CATCHUP_DAYS, X_GAP_HOURS = 7, 2.5  # 9:30, 12:00, 14:30, 17:00


def todays_rows(day):
    chans = ",".join(c for c in SUPPORTED if c != "x")
    rows = rest("GET", f"mkt_posts?scheduled_for=eq.{day}&status=eq.approved&posted_url=is.null"
                       f"&channel=in.({chans})&{ROW_COLS}")
    since = (datetime.date.fromisoformat(day) - datetime.timedelta(days=X_CATCHUP_DAYS)).isoformat()
    xs = rest("GET", f"mkt_posts?channel=eq.x&status=eq.approved&posted_url=is.null&scheduled_for=gte.{since}"
                     f"&scheduled_for=lte.{day}&order=scheduled_for,created_at&{ROW_COLS}")
    last = rest("GET", "mkt_posts?channel=eq.x&posted_at=not.is.null&order=posted_at.desc&limit=1&select=posted_at")
    return rows + next_x(xs, last[0]["posted_at"] if last else None, datetime.datetime.now(datetime.timezone.utc))


def next_x(xs, last_posted_at, now):
    """At most one X row (the oldest due), and none until X_GAP_HOURS after the last X post."""
    if last_posted_at and now - datetime.datetime.fromisoformat(last_posted_at) < datetime.timedelta(hours=X_GAP_HOURS):
        return []
    return xs[:1]


def compose_text(row):
    """Post text = hook, body, cta, hashtags; blank line between the ones that exist."""
    parts = [(row.get(k) or "").strip() for k in ("hook", "body", "cta", "hashtags")]
    return "\n\n".join(p for p in parts if p)


def needs_link_comment(row, text):
    return row["channel"] == "linkedin" and "in the comments" in text.lower()


def first_comment(row, text, default_link):
    """Studio's first comment: sample_comments, else a 'First comment: ...' line in notes,
    else (LinkedIn text that promises a link in the comments) the post's link."""
    c = (row.get("sample_comments") or "").strip()
    if not c:
        m = re.search(r"^First comment:\s*(.+?)\s*$", row.get("notes") or "", re.M | re.I)
        c = m.group(1) if m else ""
    if not c and needs_link_comment(row, text):
        c = f"Try it here: {row.get('link_url') or default_link}"
    return c


VIDEO = re.compile(r"\.(mp4|mov|webm)(\?|$)", re.I)


def fetch_image(row, video=False):
    """First asset (or first video asset when video=True), downloaded to WORK."""
    urls = [u for u in (row.get("asset_urls") or []) if not video or VIDEO.search(u)]
    if not urls:
        return None
    os.makedirs(WORK, exist_ok=True)
    ext = os.path.splitext(urls[0].split("?")[0])[1] or ".png"
    path = f"{WORK}/{row['id']}{ext}"
    urllib.request.urlretrieve(urls[0], path)
    return path


# --- browser-harness programs (helpers are pre-imported inside browser-harness) ---
COMMON = r'''
import json, time, re
P = json.loads(PARAMS)
def arm():
    """Written right before the irreversible click: a crash after it must never lead to a second post."""
    if P.get("attempt_file"):
        with open(P["attempt_file"], "w") as f: f.write(json.dumps({"at": time.time()}))
def type_lines(text):
    lines = text.split("\n")
    for i, l in enumerate(lines):
        if l: cdp("Input.insertText", text=l)
        if i < len(lines) - 1:
            cdp("Input.dispatchKeyEvent", type="keyDown", key="Enter", code="Enter", windowsVirtualKeyCode=13, text="\r")
            cdp("Input.dispatchKeyEvent", type="keyUp", key="Enter", code="Enter", windowsVirtualKeyCode=13)
def click_el(expr):
    r = js("(()=>{const e=" + expr + ";if(!e)return null;e.scrollIntoView({block:'center'});const x=e.getBoundingClientRect();return [x.x+x.width/2,x.y+x.height/2]})()")
    if not r: raise SystemExit("element not found: " + expr[:80])
    click_at_xy(r[0], r[1]); return r
def js_click(expr):
    ok = js("(()=>{let e=" + expr + ";if(!e)return false;let c=e;while(c&&!(c.tagName==='BUTTON'||c.tagName==='A'||c.getAttribute('role')==='button'))c=c.parentElement;(c||e).click();return true})()")
    if not ok: raise SystemExit("element not found: " + expr[:80])
def result(**kw): print("RESULT:" + json.dumps(kw))
def check_text(expr, where):
    """Abort before posting unless the composer holds the full post text (whitespace-insensitive)."""
    got = " ".join((js("(()=>{const e=" + expr + ";return e?e.innerText:''})()") or "").split())
    if got != " ".join(P["text"].split()): raise SystemExit(where + ": post text did not land in the composer (got " + repr(got[:60]) + "); nothing posted")
def front(url):
    new_tab(url); wait_for_load(); cdp("Page.bringToFront")  # background tabs drop typed text
'''

X_PROG = COMMON + r'''
front("https://x.com/home"); time.sleep(3)
# X's SPA can take well over 5 s to draw (12-08 17:00 and 17:01 failed on a half-drawn page): wait for the profile link + composer
for _ in range(50):
    if js("!!document.querySelector('a[data-testid=\"AppTabBar_Profile_Link\"]') && !!document.querySelector('[data-testid=\"tweetTextarea_0\"]')"): break
    time.sleep(0.5)
# The switcher shows only an avatar in narrow windows; the Profile link carries the handle at any width.
who = js("(()=>{const p=document.querySelector('a[data-testid=\"AppTabBar_Profile_Link\"]');const a=document.querySelector('[data-testid=\"SideNav_AccountSwitcher_Button\"]');return (p?'@'+p.getAttribute('href').replace('/',''):'')+'\\n'+(a?a.innerText:'')})()") or ""
if ("@" + P["handle"]).lower() not in who.lower(): raise SystemExit("ACCOUNT MISMATCH on X: " + who.replace("\n", " "))
if P["dry"]: result(ok=True, dry=True, account="@" + P["handle"]); raise SystemExit(0)
if P["image"]:
    doc = cdp("DOM.getDocument", depth=-1, pierce=True)
    nid = cdp("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector='input[data-testid="fileInput"]')["nodeId"]
    cdp("DOM.setFileInputFiles", files=[P["image"]], nodeId=nid); time.sleep(6)
# X can re-render the composer after an upload (12-08 17:00: "element not found" right after the image went in); wait for it
for _ in range(40):
    if js("!!document.querySelector('[data-testid=\"tweetTextarea_0\"]')"): break
    time.sleep(0.5)
click_el("document.querySelector('[data-testid=\"tweetTextarea_0\"]')"); time.sleep(0.5)
type_lines(P["text"]); time.sleep(2)
check_text("document.querySelector('[data-testid=\"tweetTextarea_0\"]')", "X")
for _ in range(120):  # a video upload keeps Post disabled until X has processed it
    if js("(()=>{const b=document.querySelector('[data-testid=\"tweetButtonInline\"]');return b&&b.getAttribute('aria-disabled')!=='true'})()"): break
    time.sleep(1)
else:
    raise SystemExit("X: Post stayed disabled for 2 minutes after adding the media; nothing was sent")
# 12-05..12-08: a click while the tab was not in front left the post in the composer and nothing went out.
# Bring the tab forward, click, and click again only while the text is still in the composer (never sent twice).
SENT = "/your post was sent/i.test(document.body.innerText)||!(document.querySelector('[data-testid=\"tweetTextarea_0\"]')?.innerText||'').trim()"
arm()
for _ in range(3):
    cdp("Page.bringToFront"); click_el("document.querySelector('[data-testid=\"tweetButtonInline\"]')")
    for _ in range(10):
        time.sleep(1)
        if js(SENT): break
    if js(SENT): break
else:
    raise SystemExit("X: clicked Post 3 times but the text is still in the composer; nothing was sent")
time.sleep(4)
'''

X_FIND = r'''
probe = P["text"][:40]
for _ in range(4):
    goto_url("https://x.com/search?q=from%3A" + P["handle"] + "&f=live"); wait_for_load(); time.sleep(5)
    url = js("(()=>{const a=[...document.querySelectorAll('article')].find(x=>x.innerText.includes(" + json.dumps(probe) + "));if(!a)return null;const t=a.querySelector('time');return t&&t.closest('a')?t.closest('a').href:null})()")
    if url: result(ok=True, url=url); raise SystemExit(0)
raise SystemExit("X: posted but could not find the live post URL; check the profile")
'''
X_PROG += X_FIND

LINKEDIN_PROG = COMMON + r'''
front("https://www.linkedin.com/company/" + P["company_id"] + "/admin/page-posts/published/"); time.sleep(6)
if "/company/" + P["company_id"] + "/admin" not in page_info()["url"]: raise SystemExit("ACCOUNT MISMATCH on LinkedIn: not an admin of company " + P["company_id"])
if P["dry"]: result(ok=True, dry=True, account="company " + P["company_id"]); raise SystemExit(0)
click_el("[...document.querySelectorAll('button,div[role=button]')].find(x=>x.innerText.trim()==='Start a post')"); time.sleep(3)
head = js("(()=>{const d=document.querySelector('[role=dialog]');return d?d.innerText.slice(0,200):''})()") or ""
if P["company_name"] not in head: raise SystemExit("ACCOUNT MISMATCH on LinkedIn: composer is not posting as " + P["company_name"])
LED = "document.querySelector('[role=dialog] [contenteditable=true]')"
click_el(LED); time.sleep(0.5)
# Enter keys scramble line order (and drop lines) in LinkedIn's editor; one insertText keeps it.
cdp("Input.insertText", text=P["text"]); time.sleep(2)
check_text(LED, "LinkedIn")
if P["image"]:
    cdp("Page.enable"); cdp("Page.setInterceptFileChooserDialog", enabled=True); drain_events()
    click_el("document.querySelector('[role=dialog] button[aria-label=\"Add media\"]')"); time.sleep(2)
    ev = [e for e in drain_events() if e.get("method") == "Page.fileChooserOpened"]
    cdp("Page.setInterceptFileChooserDialog", enabled=False)
    if not ev: raise SystemExit("LinkedIn: file chooser did not open")
    cdp("DOM.setFileInputFiles", files=[P["image"]], backendNodeId=ev[0]["params"]["backendNodeId"]); time.sleep(4)
    click_el("[...document.querySelectorAll('[role=dialog] button')].find(x=>x.innerText.trim()==='Next')"); time.sleep(3)
check_text(LED, "LinkedIn")
arm(); click_el("[...document.querySelectorAll('[role=dialog] button')].find(x=>x.innerText.trim()==='Post')"); time.sleep(8)
'''

LINKEDIN_FIND = r'''
goto_url("https://www.linkedin.com/company/" + P["company_id"] + "/admin/page-posts/published/"); wait_for_load(); time.sleep(6)
probe = json.dumps(P["text"][:40])
urn = js("(()=>{const e=[...document.querySelectorAll('[data-urn]')].find(x=>x.innerText.includes(" + probe + "));return e?e.getAttribute('data-urn'):null})()")
if not urn: raise SystemExit("LinkedIn: posted but the post was not found on the page")
'''

LINKEDIN_COMMENT = r'''
if P["comment"]:
    post = "[...document.querySelectorAll('[data-urn]')].find(x=>x.getAttribute('data-urn')===" + json.dumps(urn) + ")"
    click_el("[...(" + post + ").querySelectorAll('button')].find(x=>x.innerText.trim()==='Comment')"); time.sleep(2)
    click_el("(" + post + ").querySelector('[contenteditable=true]')"); time.sleep(0.5)
    cdp("Input.insertText", text=P["comment"]); time.sleep(2)
    click_el("[...(" + post + ").querySelectorAll('button')].find(b=>b.innerText.trim()==='Comment'&&b.className.includes('primary'))"); time.sleep(4)
'''
LINKEDIN_DONE = '''
result(ok=True, url="https://www.linkedin.com/feed/update/" + urn + "/")
'''
LINKEDIN_PROG += LINKEDIN_FIND + LINKEDIN_COMMENT + LINKEDIN_DONE

INSTAGRAM_PROG = COMMON + r'''
front("https://www.instagram.com/"); time.sleep(6)
own = js("[...document.querySelectorAll('a[href]')].map(a=>a.getAttribute('href')).includes('/" + P["handle"] + "/')")
if not own: raise SystemExit("ACCOUNT MISMATCH on Instagram: no link to /" + P["handle"] + "/ in the signed-in nav")
if P["dry"]: result(ok=True, dry=True, account=P["handle"]); raise SystemExit(0)
if not P["image"]: raise SystemExit("Instagram needs an image; row has none")
js_click("(()=>{const s=[...document.querySelectorAll('svg[aria-label]')].find(e=>/new post/i.test(e.getAttribute('aria-label')));return s})()"); time.sleep(2)
js_click("[...document.querySelectorAll('span,div,a')].find(e=>!e.children.length&&e.innerText.trim()==='Post')"); time.sleep(3)
doc = cdp("DOM.getDocument", depth=-1, pierce=True)
nid = cdp("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector='[role=dialog] input[type=file]')["nodeId"]
cdp("DOM.setFileInputFiles", files=[P["image"]], nodeId=nid); time.sleep(4)
js_click("document.querySelector('[role=dialog] svg[aria-label=\"Select crop\"]')"); time.sleep(1.5)
js_click("[...document.querySelectorAll('[role=dialog] span,[role=dialog] div')].find(e=>!e.children.length&&e.innerText.trim()==='" + P["crop"] + "')"); time.sleep(1.5)
for _ in range(2):
    js_click("[...document.querySelectorAll('[role=dialog] div,[role=dialog] button')].find(e=>!e.children.length&&e.innerText.trim()==='Next')"); time.sleep(3)
click_el("document.querySelector('[role=dialog] [contenteditable=true]')"); time.sleep(0.5)
type_lines(P["text"]); time.sleep(1.5)
check_text("document.querySelector('[role=dialog] [contenteditable=true]')", "Instagram")
if P["handle"] not in (js("document.querySelector('[role=dialog]').innerText") or ""): raise SystemExit("ACCOUNT MISMATCH on Instagram share screen")
SHARE = "[...document.querySelectorAll('[role=dialog] div,[role=dialog] button')].find(e=>!e.children.length&&e.innerText.trim()==='Share')"
# A simulated click never leaves the caption box and posts went out with no caption (11-30 to 12-02): click for real.
arm(); click_el(SHARE)
for i in range(15):
    time.sleep(3)
    if i == 2 and js("!!(" + SHARE + ")"): js_click(SHARE)  # the real click missed: the composer is still waiting
    t = js("(()=>{const d=document.querySelector('[role=dialog]');return d?d.innerText:''})()") or ""
    if "shared" in t.lower(): break
else:
    raise SystemExit("Instagram: no 'shared' confirmation")
'''

# The grid shows no captions: open the newest posts and match the caption (the first grid link can be a pinned post).
INSTAGRAM_FIND = r'''
goto_url("https://www.instagram.com/" + P["handle"] + "/"); wait_for_load(); time.sleep(6)
hrefs = js("[...new Set([...document.querySelectorAll('a[href*=\"/p/\"]')].map(a=>a.getAttribute('href').replace(/^\\/[^/]+\\/p\\//,'/p/')))].slice(0,6)") or []
probe = re.sub(r"\s", "", P["text"])[:40]
for h in hrefs:
    goto_url("https://www.instagram.com" + h); wait_for_load(); time.sleep(5)
    if probe in re.sub(r"\s", "", js("document.body.innerText") or ""):
        result(ok=True, url="https://www.instagram.com" + h); raise SystemExit(0)
raise SystemExit("Instagram: no recent post on @" + P["handle"] + " carries this caption; check the profile")
'''
INSTAGRAM_PROG += INSTAGRAM_FIND

# Instagram dropped (part of) the caption: edit our own post so it carries the approved text. Never posts anything new.
INSTAGRAM_REPAIR = COMMON + r'''
import datetime
front("https://www.instagram.com/" + P["handle"] + "/"); time.sleep(6)
url = P["url"]
if not url:  # only a post made right after our own Share click can be ours to repair
    hrefs = js("[...new Set([...document.querySelectorAll('a[href*=\"/p/\"]')].map(a=>a.getAttribute('href').replace(/^\\/[^/]+\\/p\\//,'/p/')))].slice(0,6)") or []
    for h in hrefs:
        goto_url("https://www.instagram.com" + h); wait_for_load(); time.sleep(5)
        # An edited post shows its edit time first, so look at every time on it.
        made = js("[...document.querySelectorAll('time')].map(t=>t.dateTime).filter(Boolean)") or []
        ts = [datetime.datetime.fromisoformat(m.replace("Z", "+00:00")).timestamp() for m in made]
        if any(P["at"] - 60 <= t <= P["at"] + 600 for t in ts): url = "https://www.instagram.com" + h; break
    if not url: raise SystemExit("Instagram: no post from that run on @" + P["handle"])
goto_url(url); wait_for_load(); time.sleep(6)
js_click("document.querySelector('main svg[aria-label=\"More options\"]')"); time.sleep(2)
# Exact word only: "Delete" sits right above "Edit" in this menu.
js_click("[...document.querySelectorAll('[role=dialog] *,[role=menu] *')].find(e=>!e.children.length&&e.textContent.trim()==='Edit')"); time.sleep(5)
if "Edit info" not in (js("[...document.querySelectorAll('[role=dialog]')].map(d=>d.innerText.slice(0,80)).join(' ')") or ""): raise SystemExit("Instagram: the edit screen did not open")
ED = "[...document.querySelectorAll('[role=dialog] [contenteditable=true]')].at(-1)"
click_el(ED); time.sleep(0.5)
cdp("Input.dispatchKeyEvent", type="keyDown", key="a", code="KeyA", modifiers=4, windowsVirtualKeyCode=65, commands=["selectAll"])
cdp("Input.dispatchKeyEvent", type="keyUp", key="a", code="KeyA", modifiers=4, windowsVirtualKeyCode=65)
cdp("Input.dispatchKeyEvent", type="keyDown", key="Backspace", code="Backspace", windowsVirtualKeyCode=8)
cdp("Input.dispatchKeyEvent", type="keyUp", key="Backspace", code="Backspace", windowsVirtualKeyCode=8); time.sleep(0.8)
type_lines(P["text"]); time.sleep(1.5)
check_text(ED, "Instagram edit")
click_el("[...document.querySelectorAll('[role=dialog] div,[role=dialog] button')].find(e=>!e.children.length&&e.innerText.trim()==='Done')"); time.sleep(7)
goto_url(url); wait_for_load(); time.sleep(6)
squash = lambda t: re.sub(r"\s", "", t or "")
if squash(P["text"]) not in squash(js("document.body.innerText")): raise SystemExit("Instagram: the caption is still not on " + url)
result(ok=True, url=url)
'''

# Facebook Page (new Pages experience: Adam's login switched into the Page profile).
FACEBOOK_PROG = COMMON + r'''
PAGE = "https://www.facebook.com/profile.php?id=" + P["page_id"]
D = "[...document.querySelectorAll('[role=dialog][aria-label=\\\"Create post\\\"]')].find(d=>d.querySelector('[contenteditable=true]'))"
new_tab(PAGE); wait_for_load(); cdp("Page.bringToFront"); time.sleep(6)  # background tabs stall the composer's slide to Post settings
# "Manage Page" also shows while acting as Adam's personal profile; "Switch into ... Page" means we are NOT the Page.
if P["page_id"] not in page_info()["url"] or not js("document.body.innerText.includes('Manage Page')") or js("/Switch into .{0,40}Page/.test(document.body.innerText)"):
    raise SystemExit("ACCOUNT MISMATCH on Facebook: not managing page " + P["page_id"] + " (switch into the VendHub Page profile)")
if P["dry"]: result(ok=True, dry=True, account="page " + P["page_name"] + " " + P["page_id"]); raise SystemExit(0)
js("(()=>{const e=[...document.querySelectorAll('[role=button]')].filter(b=>/on your mind/i.test(b.innerText)).pop();if(e)e.click()})()"); time.sleep(4)
head = js("(()=>{const d=" + D + ";return d?d.innerText.slice(0,80):''})()") or ""
if not head: raise SystemExit("Facebook: composer did not open")
if head.split("\n")[1:2] != [P["page_name"]]: raise SystemExit("ACCOUNT MISMATCH on Facebook: composer posts as " + head.replace("\n", " / ")[:60])
for _ in range(5):  # photos left over from an old draft
    if not js("!!(" + D + ").querySelector('[aria-label=\\\"Remove post attachment\\\"]')"): break
    click_el("(" + D + ").querySelector('[aria-label=\\\"Remove post attachment\\\"]')"); time.sleep(1.5)
if P["image"]:
    doc = cdp("DOM.getDocument", depth=-1, pierce=True)
    ids = cdp("DOM.querySelectorAll", nodeId=doc["root"]["nodeId"], selector='[role=dialog][aria-label="Create post"] input[type=file]')["nodeIds"]
    if not ids: raise SystemExit("Facebook: no photo input in the composer")
    cdp("DOM.setFileInputFiles", files=[P["image"]], nodeId=ids[0]); time.sleep(8)
ED = "(" + D + ").querySelector('[contenteditable=true]')"
click_el(ED); time.sleep(0.5)
# Facebook keeps an unsent draft in the composer: clear it first.
cdp("Input.dispatchKeyEvent", type="keyDown", key="a", code="KeyA", modifiers=4, windowsVirtualKeyCode=65, commands=["selectAll"])
cdp("Input.dispatchKeyEvent", type="keyUp", key="a", code="KeyA", modifiers=4, windowsVirtualKeyCode=65)
cdp("Input.dispatchKeyEvent", type="keyDown", key="Backspace", code="Backspace", windowsVirtualKeyCode=8)
cdp("Input.dispatchKeyEvent", type="keyUp", key="Backspace", code="Backspace", windowsVirtualKeyCode=8); time.sleep(0.5)
# Enter keys scramble lines in Facebook's editor; a paste keeps paragraphs in order.
js("(()=>{const e=" + ED + ";e.focus();const dt=new DataTransfer();dt.setData('text/plain'," + json.dumps(P["text"]) + ");e.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))})()"); time.sleep(2)
typed = " ".join((js(ED + ".innerText") or "").split())
want = " ".join(P["text"].split())
if typed != want: raise SystemExit("Facebook: composer text does not match the post: " + typed[:80])
BTN = lambda label: "[...document.querySelectorAll('[role=dialog] [role=button]')].find(b=>(b.getAttribute('aria-label')||b.innerText||'').trim()===" + json.dumps(label) + "&&b.getAttribute('aria-disabled')!=='true'&&b.getBoundingClientRect().width>0)"
for _ in range(30):  # Next stays disabled while the photo processes; skipping it means Post never appears
    if js("!!(" + BTN("Next") + ")") or js("!!(" + BTN("Post") + ")"): break
    time.sleep(1)
if js("!!(" + BTN("Next") + ")"):
    click_el(BTN("Next")); time.sleep(3)
for _ in range(30):
    if js("!!(" + BTN("Post") + ")"): break
    time.sleep(1)
else:
    raise SystemExit("Facebook: Post button never enabled")
time.sleep(3)  # let the Post settings panel finish sliding in: a coordinate click mid-slide lands on "Scheduling options"
arm()
if not js("(()=>{const b=" + BTN("Post") + ";if(!b)return false;b.click();return true})()"): raise SystemExit("Facebook: Post button vanished; nothing posted")
for _ in range(30):  # leaving while the composer is open triggers Chrome's "Leave site?" and stalls the run
    time.sleep(1)
    js("(()=>{const b=[...document.querySelectorAll('[role=dialog] [role=button]')].find(b=>(b.innerText||'').trim()==='Not now'&&b.getBoundingClientRect().width>0);if(b)b.click()})()")  # "Add a Call Now button?" upsell holds the post
    if not js("[...document.querySelectorAll('[role=dialog][aria-label=\\\"Create post\\\"]')].some(d=>d.getBoundingClientRect().width>0&&d.querySelector('[contenteditable=true]'))"): break
else:
    raise SystemExit("Facebook: composer still open after Post (check Scheduling options); nothing confirmed, row left approved")
time.sleep(5)
'''

FACEBOOK_FIND = r'''
PAGE = "https://www.facebook.com/profile.php?id=" + P["page_id"]
# First line only: the Page collapses long posts to "first line… See more", so text past the first newline is not on screen.
probe = json.dumps(P["text"].strip().splitlines()[0][:40])
for _ in range(4):
    goto_url(PAGE); wait_for_load(); time.sleep(6)
    for _ in range(4):  # the posts list lazy-loads below the fold
        if js("document.body.innerText.includes(" + probe + ")"): break
        js("window.scrollBy(0, 1200)"); time.sleep(3)
    # New Pages layout has no role=article: walk up from the text node to the post's permalink.
    hit = js("(()=>{const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let n;while(n=w.nextNode()){if(!n.parentElement.closest('[role=dialog]')&&n.nodeValue.includes(" + probe + ")){let e=n.parentElement;for(let i=0;i<30&&e;i++,e=e.parentElement){const l=[...e.querySelectorAll('a[href]')].map(a=>a.href).find(h=>/\\/posts\\/|story_fbid|permalink|pfbid|\\/photo/.test(h));if(l)return l}}}return null})()")
    if hit: result(ok=True, url=hit.split("&__cft__")[0].split("?__")[0]); raise SystemExit(0)
raise SystemExit("Facebook: posted but not found on the Page yet; check it before retrying (row left approved)")
'''
FACEBOOK_PROG += FACEBOOK_FIND

# YouTube Shorts: a vertical video (<= 3 min) uploaded in YouTube Studio is filed as a Short.
YOUTUBE_PROG = COMMON + r'''
def rc(sel):
    click_el("document.querySelector(" + json.dumps(sel) + ")"); time.sleep(0.6)
def replace_text(sel, text):
    rc(sel)
    cdp("Input.dispatchKeyEvent", type="keyDown", key="a", code="KeyA", modifiers=4, windowsVirtualKeyCode=65, commands=["selectAll"])
    cdp("Input.dispatchKeyEvent", type="keyUp", key="a", code="KeyA", modifiers=4, windowsVirtualKeyCode=65)
    cdp("Input.dispatchKeyEvent", type="keyDown", key="Backspace", code="Backspace", windowsVirtualKeyCode=8)
    cdp("Input.dispatchKeyEvent", type="keyUp", key="Backspace", code="Backspace", windowsVirtualKeyCode=8)
    js("(()=>{const e=document.querySelector(" + json.dumps(sel) + ");e.focus();const dt=new DataTransfer();dt.setData('text/plain'," + json.dumps(text) + ");e.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))})()"); time.sleep(1)
    got = " ".join((js("document.querySelector(" + json.dumps(sel) + ").innerText") or "").split())
    if got != " ".join(text.split()): raise SystemExit("YouTube: text did not land in " + sel + ": " + got[:60])
HOME_URL = "https://studio.youtube.com/channel/" + P["channel_id"]
new_tab(HOME_URL); wait_for_load(); cdp("Page.bringToFront"); time.sleep(8)
name = js("(()=>{const e=document.querySelector('#entity-name, ytcp-entity-name');return e?e.innerText.trim():''})()") or ""
if P["channel_id"] not in page_info()["url"] or name != P["channel_name"]:
    raise SystemExit("ACCOUNT MISMATCH on YouTube: Studio is on '" + name + "' " + page_info()["url"][-40:] + " (switch to the VendHub channel)")
if P["dry"]: result(ok=True, dry=True, account="channel " + name + " " + P["channel_id"]); raise SystemExit(0)
if not P["video"]: raise SystemExit("YouTube needs a video (mp4/mov/webm); row has none")
goto_url(HOME_URL + "/videos/upload?d=ud"); wait_for_load(); time.sleep(8)
doc = cdp("DOM.getDocument", depth=-1, pierce=True)
ids = cdp("DOM.querySelectorAll", nodeId=doc["root"]["nodeId"], selector="ytcp-uploads-file-picker input[type=file]")["nodeIds"]
if not ids: raise SystemExit("YouTube: upload picker not found")
cdp("DOM.setFileInputFiles", files=[P["video"]], nodeId=ids[0])
for _ in range(30):
    time.sleep(2)
    if js("!!document.querySelector('#title-textarea #textbox')"): break
else:
    raise SystemExit("YouTube: details form never appeared")
replace_text("#title-textarea #textbox", P["title"])
replace_text("#description-textarea #textbox", P["description"])
rc('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]')
link = js("(()=>{const a=document.querySelector('ytcp-video-info a');return a?a.href:''})()") or ""
for _ in range(3):
    rc("#next-button"); time.sleep(2)
rc('tp-yt-paper-radio-button[name="PUBLIC"]')
if not js("document.querySelector('tp-yt-paper-radio-button[name=PUBLIC]').hasAttribute('checked')"): raise SystemExit("YouTube: could not set Public")
for _ in range(90):  # Publish stays disabled until the upload finishes
    if js("(()=>{const b=document.querySelector('#done-button');return b&&b.getAttribute('aria-disabled')!=='true'&&b.innerText.trim()==='Publish'})()"): break
    time.sleep(2)
else:
    raise SystemExit("YouTube: Publish never enabled (still uploading?); draft left private")
arm(); rc("#done-button")
for _ in range(30):
    time.sleep(2)
    if js("/(video|short) published/i.test(document.body.innerText)"): break
else:
    raise SystemExit("YouTube: no 'published' confirmation; check Studio before retrying")
if not link: link = HOME_URL + "/videos/short"
result(ok=True, url=link)
'''


# Open the live post and check it carries every line of the caption, the image/video and the first comment.
VERIFY_PROG = COMMON + r'''
front(P["url"]); time.sleep(9)
for label in ("See more", "…more", "… more", "more"):  # expand truncated captions
    js("(()=>{const b=[...document.querySelectorAll('[role=button],button,span')].find(b=>b.children.length===0&&b.innerText.trim()===" + json.dumps(label) + "&&b.getBoundingClientRect().width>0);if(b)b.click()})()")
time.sleep(2)
squash = lambda t: re.sub(r"\s", "", t or "")
body = squash(js("document.body.innerText"))
missing = [l.strip() for l in P["chunks"] if squash(l) not in body]
media = js("[...document.images].some(i=>i.naturalWidth>=300&&i.naturalHeight>=300&&i.getBoundingClientRect().width>=200)||!!document.querySelector('video')")
comment = (not P["comment"]) or squash(P["comment"]) in body
result(ok=True, missing=missing, media=bool(media), comment=comment)
'''


def caption_chunks(text):
    """Caption lines to find on the live post, links removed (platforms shorten and wrap them)."""
    return [c for c in (re.sub(r"https?://\S+", "", l).strip() for l in text.split("\n")) if c]


def verify_live(row, url, cfg):
    """None when the live post shows the full caption, its media and its first comment; else what is missing."""
    text = compose_text(row)
    want_media = bool(row.get("asset_urls")) and row["channel"] != "youtube"
    comment = first_comment(row, text, cfg["default_link"]) if row["channel"] == "linkedin" else ""
    res = _run_bh(VERIFY_PROG, {"url": url, "chunks": caption_chunks(text), "comment": comment})
    if not res.get("ok"):
        return f"could not open the live post: {res.get('error')}"
    problems = []
    if res["missing"]:
        problems.append(f"caption missing {len(res['missing'])} line(s), e.g. {res['missing'][0][:50]!r}")
    if want_media and not res["media"]:
        problems.append("image/video not showing")
    if not res["comment"]:
        problems.append(f"first comment {comment[:40]!r} not showing")
    return "; ".join(problems) or None


def youtube_fields(text):
    """Title = first line (YouTube max 100 chars, no angle brackets); description = the rest."""
    first, _, rest = text.partition("\n")
    title = re.sub(r"[<>]", "", first).strip()[:100]
    return title, (rest.strip() or text)


def chrome_up():
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{CDP_PORT}/json/version", timeout=3).read()
        return True
    except OSError:
        return False


def ensure_chrome():
    """Start the posting Chrome (own profile, own debug port) if it is not running."""
    if chrome_up():
        return
    os.makedirs(CHROME_DIR, exist_ok=True)
    subprocess.run(["open", "-na", "Google Chrome", "--args", f"--user-data-dir={CHROME_DIR}",
                    f"--remote-debugging-port={CDP_PORT}", "--no-first-run", "--no-default-browser-check",
                    "about:blank"], check=True)
    for _ in range(30):
        if chrome_up():
            return
        time.sleep(1)
    raise SystemExit(f"posting Chrome did not start on port {CDP_PORT}")


def _run_bh(prog, params):
    code = f"PARAMS = {json.dumps(json.dumps(params))}\n" + prog
    env = {**os.environ, "BU_NAME": "vendhub-social", "BU_CDP_URL": f"http://127.0.0.1:{CDP_PORT}"}
    try:
        p = subprocess.run([BH], input=code, capture_output=True, text=True, timeout=420, env=env)
        out, rc = (p.stdout or "") + (p.stderr or ""), p.returncode
    except subprocess.TimeoutExpired as e:
        out, rc = f"{e.stdout or ''}{e.stderr or ''}\ntimed out after 420s", "timeout"
        out = out if isinstance(out, str) else out.decode(errors="replace")
    m = re.findall(r"RESULT:(\{.*\})", out)
    if m:
        return json.loads(m[-1])
    tail = [l for l in out.strip().splitlines() if l.strip()][-3:]
    return {"ok": False, "error": " | ".join(tail) or f"exit {rc}"}


def attempt_file(row):
    os.makedirs(ATTEMPTS, exist_ok=True)
    return f"{ATTEMPTS}/{row['id']}"


def find_row(row, cfg):
    """After a clicked-but-unconfirmed run: only look for the post, never post again."""
    acc, text = cfg["accounts"], compose_text(row)
    start = 'front("about:blank")\n'
    progs = {"x": (X_FIND, {"handle": acc["x"]}),
             "linkedin": (LINKEDIN_FIND + LINKEDIN_DONE, {"company_id": acc["linkedin_company_id"]}),
             "instagram": (INSTAGRAM_FIND, {"handle": acc["instagram"]}),
             "facebook": (FACEBOOK_FIND, {"page_id": acc["facebook_page_id"]})}
    if row["channel"] not in progs:
        return {"ok": False, "error": "publish was clicked in an earlier run; check YouTube Studio by hand"}
    prog, params = progs[row["channel"]]
    return _run_bh(COMMON + start + prog, {**params, "text": text})


def repair_instagram(row, cfg, url=None):
    """Put the approved caption on our own post: at `url`, or the one made by this row's recorded Share click."""
    at = 0
    if not url:
        with open(attempt_file(row)) as f:
            at = json.load(f)["at"]
    log(f"  repairing the Instagram caption for '{row['title']}'")
    return _run_bh(INSTAGRAM_REPAIR, {"handle": cfg["accounts"]["instagram"], "text": compose_text(row), "url": url, "at": at})


def post_row(row, cfg, dry):
    ch, acc = row["channel"], cfg["accounts"]
    text = compose_text(row)
    if not text:
        return {"ok": False, "error": "empty post text"}
    image = None if dry else fetch_image(row)
    run_bh = lambda prog, params: _run_bh(prog, {**params, "attempt_file": None if dry else attempt_file(row)})
    if ch == "x":
        return run_bh(X_PROG, {"dry": dry, "handle": acc["x"], "text": text, "image": image})
    if ch == "linkedin":
        return run_bh(LINKEDIN_PROG, {"dry": dry, "company_id": acc["linkedin_company_id"],
                                      "company_name": acc["linkedin_company_name"], "text": text,
                                      "image": image, "comment": first_comment(row, text, cfg["default_link"])})
    if ch == "instagram":
        return run_bh(INSTAGRAM_PROG, {"dry": dry, "handle": acc["instagram"], "text": text,
                                       "image": image, "crop": "4:5"})
    if ch == "facebook":
        return run_bh(FACEBOOK_PROG, {"dry": dry, "page_id": acc["facebook_page_id"],
                                      "page_name": acc["facebook_page_name"], "text": text, "image": image})
    if ch == "youtube":
        title, description = youtube_fields(text)
        return run_bh(YOUTUBE_PROG, {"dry": dry, "channel_id": acc["youtube_channel_id"],
                                     "channel_name": acc["youtube_channel_name"], "title": title,
                                     "description": description, "video": None if dry else fetch_image(row, video=True)})
    return {"ok": False, "error": f"channel {ch} not supported"}


def mark_posted(row_id, url):
    now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    out = rest("PATCH", f"mkt_posts?id=eq.{row_id}&status=eq.approved",
               {"status": "posted", "posted_url": url, "posted_at": now})
    if len(out) != 1:
        raise RuntimeError(f"mark posted matched {len(out)} rows for {row_id}")


def note_row(row, msg):
    """Show the latest autopost result in the post's notes in Studio (replaces the previous Autopost line)."""
    kept = [l for l in (row.get("notes") or "").splitlines() if not l.startswith("Autopost ")]
    stamp = datetime.datetime.now(ZoneInfo("America/Los_Angeles")).strftime("%m-%d %H:%M")
    notes = "\n".join(kept + ([f"Autopost {stamp}: {msg}"] if msg else [])).strip()
    if notes != (row.get("notes") or "").strip():
        rest("PATCH", f"mkt_posts?id=eq.{row['id']}", {"notes": notes})


def publish(row, cfg):
    """Post (or, if an earlier run already clicked publish, only find) one row. Returns (url, error)."""
    if os.path.exists(attempt_file(row)):
        res = find_row(row, cfg)
        if not res.get("ok") and row["channel"] == "instagram":
            res = repair_instagram(row, cfg)
        if not res.get("ok"):
            return None, f"publish was clicked in an earlier run but the post was not found ({res.get('error')}); check the account, then delete {attempt_file(row)} to allow a repost"
        return res["url"], None
    res = post_row(row, cfg, dry=False)
    if res.get("ok"):
        return res["url"], None
    if os.path.exists(attempt_file(row)):  # clicked, then lost: look before anyone retries
        found = find_row(row, cfg)
        if not found.get("ok") and row["channel"] == "instagram":
            found = repair_instagram(row, cfg)
        if found.get("ok"):
            return found["url"], None
    return None, res.get("error")


def run(day, live):
    cfg = load_config()
    rows = todays_rows(day)
    if rows or not live:
        ensure_chrome()
    if live and not rows:
        return 0  # nothing left today: quiet, this runs every 30 minutes
    log(f"{day}: {len(rows)} approved, unposted row(s) for {', '.join(SUPPORTED)} ({'LIVE' if live else 'dry run'})")
    done, failed = [], []
    for row in rows:
        ch = row["channel"]
        if not cfg["enabled"].get(ch):
            log(f"  skip {ch} '{row['title']}': channel switched off in {CONFIG}")
            continue
        if not live:
            res = post_row(row, cfg, dry=True)
            log(f"  would post {ch} as {res.get('account')}: {compose_text(row)[:70]!r}" if res.get("ok")
                else f"  NOT READY {ch}: {res.get('error')}")
            continue
        try:
            url, err = publish(row, cfg)
        except Exception as e:  # one bad row (asset download, DB) must not stop the others
            url, err = None, f"{type(e).__name__}: {e}"
        if not url:
            failed.append(ch)
            log(f"  FAILED {ch} '{row['title']}': {err}")
            try:
                note_row(row, f"not posted: {err[:300]}")
            except Exception as e:
                log(f"  could not write the failure into Studio notes for {ch}: {e}")
            continue
        try:
            mark_posted(row["id"], url)
        except Exception as e:
            failed.append(f"{ch} (posted at {url}, Studio not updated)")
            log(f"  POSTED {ch}: {url} but marking it posted in Studio failed: {e}")
            continue
        try:
            problem = verify_live(row, url, cfg)
            if problem and ch == "instagram" and "caption missing" in problem:
                fixed = repair_instagram(row, cfg, url)
                problem = verify_live(row, url, cfg) if fixed.get("ok") else f"{problem}; repair failed: {fixed.get('error')}"
        except Exception as e:
            problem = f"live check crashed: {type(e).__name__}: {e}"
        try:
            note_row(row, f"posted, but check it: {problem}" if problem else "")
        except Exception as e:
            log(f"  could not write the check result into Studio notes for {ch}: {e}")
        (failed if problem else done).append(ch if not problem else f"{ch} (posted, {problem})")
        log(f"  POSTED {ch}: {url}" + (f"  CHECK FAILED: {problem}" if problem else "  verified: caption, media, comment"))
    if live and (done or failed):
        notify(f"Posted + verified: {', '.join(done) or 'none'}" + (f" | NEEDS YOU: {', '.join(failed)}" if failed else ""))
    return 1 if failed else 0


def preflight(day):
    """Day-before check: what will not post (unapproved, missing media) and whether every account is signed in."""
    cfg = load_config()
    ensure_chrome()
    chans = ",".join(SUPPORTED)
    rows = rest("GET", f"mkt_posts?scheduled_for=eq.{day}&channel=in.({chans})&status=not.in.(posted,skipped,idea)"
                       f"&select=id,channel,title,status,hook,body,cta,hashtags,asset_urls,notes,sample_comments")
    issues = []
    for r in rows:
        ch, label = r["channel"], f"{r['channel']} '{r['title']}'"
        if not cfg["enabled"].get(ch):
            continue
        if r["status"] != "approved":
            issues.append(f"{label} is '{r['status']}', not approved: it will not post")
        if not compose_text(r):
            issues.append(f"{label} has no text")
        if ch == "instagram" and not r.get("asset_urls"):
            issues.append(f"{label} has no image (Instagram needs one)")
        if ch == "youtube" and not any(VIDEO.search(u) for u in r.get("asset_urls") or []):
            issues.append(f"{label} has no video")
        if ch != "linkedin" and (r.get("sample_comments") or "").strip():
            issues.append(f"{label} has a first comment; only LinkedIn comments are posted automatically")
    for ch in sorted({r["channel"] for r in rows if cfg["enabled"].get(r["channel"])}):
        res = post_row({"channel": ch, "hook": "check", "id": "preflight"}, cfg, dry=True)
        if not res.get("ok"):
            issues.append(f"{ch} account check failed: {res.get('error')}")
    log(f"PREFLIGHT {day}: {len(rows)} post(s); " + ("all clear" if not issues else f"{len(issues)} issue(s)"))
    for i in issues:
        log(f"  ISSUE {i}")
    notify(f"Tomorrow ({day}): {len(rows)} posts, all clear" if not issues
           else f"Tomorrow ({day}): {len(issues)} issue(s): " + "; ".join(issues)[:200])
    return 1 if issues else 0


def login():
    """Open the five sign-in pages in the posting Chrome (one-time setup)."""
    ensure_chrome()
    _run_bh(COMMON + "for u in P['urls']: new_tab(u)\nresult(ok=True)\n", {"urls": LOGIN_URLS})
    print("Sign in on each tab of the posting Chrome (X, LinkedIn, Instagram, Facebook -> switch into the VendHub Page, YouTube -> VendHub channel), then run a dry run.")


def _plist(label, args, times):
    cal = "".join(f"<dict><key>Hour</key><integer>{h}</integer><key>Minute</key><integer>{m}</integer></dict>" for h, m in times)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>{label}</string>
<key>ProgramArguments</key><array>{"".join(f"<string>{a}</string>" for a in [sys.executable, os.path.abspath(__file__), *args])}</array>
<key>StartCalendarInterval</key><array>{cal}</array>
<key>StandardOutPath</key><string>{LOG}</string><key>StandardErrorPath</key><string>{LOG}</string>
</dict></plist>"""


def install():
    """Post at run_at, then every 30 min until LAST_RUN; check tomorrow at 17:00. Missed times run on wake."""
    cfg = load_config()
    h, m = cfg["run_at"]["hour"], cfg["run_at"]["minute"]
    jobs = [(PLIST, "com.adamwolfe.vendhub-social-post", ["--live"], run_times(h, m)),
            (PREFLIGHT_PLIST, "com.adamwolfe.vendhub-social-preflight", ["preflight"], [(17, 0)])]
    for path, label, args, times in jobs:
        with open(path, "w") as f:
            f.write(_plist(label, args, times))
        subprocess.run(["launchctl", "unload", path], capture_output=True)
        subprocess.run(["launchctl", "load", path], check=True)
        print(f"Loaded {label}: " + ", ".join(f"{a:02d}:{b:02d}" for a, b in times))


def uninstall():
    for path in (PLIST, PREFLIGHT_PLIST):
        subprocess.run(["launchctl", "unload", path], capture_output=True)
        if os.path.exists(path):
            os.remove(path)
    print("Daily jobs removed")


def self_test():
    now = datetime.datetime(2026, 12, 8, 22, 0, tzinfo=datetime.timezone.utc)
    xs = [{"id": 1}, {"id": 2}]
    assert next_x(xs, None, now) == [{"id": 1}] and next_x([], None, now) == []
    assert next_x(xs, "2026-12-08T20:30:00+00:00", now) == []  # 1.5 h ago: wait
    assert next_x(xs, "2026-12-08T19:29:00+00:00", now) == [{"id": 1}]  # 2.5 h ago: next one
    row = {"channel": "linkedin", "hook": "Hook.", "body": "Body. Link is in the comments.", "cta": "", "hashtags": None}
    assert compose_text(row) == "Hook.\n\nBody. Link is in the comments."
    assert needs_link_comment(row, compose_text(row))
    assert compose_text({"hook": " ", "body": "B", "cta": "C", "hashtags": ""}) == "B\n\nC"
    assert not needs_link_comment({"channel": "x"}, "in the comments")
    assert youtube_fields("Hook <line>\n\nBody.\nvendhubhq.com") == ("Hook line", "Body.\nvendhubhq.com")
    assert youtube_fields("Only one line")[1] == "Only one line"
    assert first_comment({"sample_comments": " Hi ", "notes": "First comment: x"}, "", "L") == "Hi"
    assert first_comment({"notes": "Post from Mike.\r\nFirst comment: vendhubhq.com\r\nMore"}, "", "L") == "vendhubhq.com"
    assert first_comment({"channel": "linkedin", "notes": ""}, "Link is in the comments.", "L") == "Try it here: L"
    assert first_comment({"channel": "x", "notes": None}, "text", "L") == ""
    assert caption_chunks("Hook.\n\nCompare: https://vendhubhq.com/x?y=1\nhttps://a.b") == ["Hook.", "Compare:"]
    assert run_times(9, 30)[:2] == [(9, 30), (10, 0)] and run_times(9, 30)[-1] == LAST_RUN and len(run_times(9, 30)) == 17
    for prog in (INSTAGRAM_PROG, INSTAGRAM_REPAIR, X_PROG, LINKEDIN_PROG, FACEBOOK_PROG, VERIFY_PROG):
        compile(prog, "browser program", "exec")
    print("self-test ok")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", nargs="?", choices=["install", "uninstall", "login", "preflight"])
    ap.add_argument("--live", action="store_true")
    ap.add_argument("--date")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    if a.self_test:
        return self_test()
    if a.cmd == "install":
        return install()
    if a.cmd == "uninstall":
        return uninstall()
    if a.cmd == "login":
        return login()
    today = datetime.datetime.now(ZoneInfo("America/Los_Angeles")).date()
    if a.cmd == "preflight":
        sys.exit(preflight(a.date or (today + datetime.timedelta(days=1)).isoformat()))
    day = a.date or today.isoformat()
    os.makedirs(WORK, exist_ok=True)
    with open(f"{WORK}/.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            log("another run is in progress; exiting")
            return 0
        sys.exit(run(day, a.live))


if __name__ == "__main__":
    main()
