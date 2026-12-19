#!/usr/bin/env python3
"""Check drafts for AI tells and learn from the owner's edits.

  voice.py check [FILE] [--template]        lint a draft (stdin if no file). Exit 1 if it has a FIX.
                                            --template allows merge tags like {{first_name}}
  voice.py draft --to EMAIL --from EMAIL    remember a draft (stdin) so `sync` can compare it with what was sent
  voice.py sync                             read-only: find the sent version of each remembered draft in Gmail
  voice.py learn --lesson "..." [--before "..." --after "..."] [--scope all] [--draft ID ...]
                                            save one lesson to LEARNED.md, which every agent reads
  voice.py harvest                          read-only: collect edits people made to AI drafts inside the owner's apps
  voice.py edits [-n 5]                     print the newest edits nobody has learned from yet (harvests first if it is a day old)
  voice.py stats                            how close the drafts were to what was sent, by month
  voice.py drop ID [ID ...]                 forget drafts or edits that have nothing to teach
  voice.py export FILE [--voice]            write the rules (and with --voice the owner's habits) into an app as a .ts or .md file
  voice.py apps                             show which apps have an old copy of the rules
  voice.py selftest

Private data lives in ~/.claude/voice (or $VOICE_HOME), never in this repo.
"""
import argparse, base64, datetime, difflib, hashlib, html, json, os, re, subprocess, sys, tempfile, uuid
from pathlib import Path

HOME = Path(os.environ.get("VOICE_HOME") or Path.home() / ".claude" / "voice").absolute()
DRAFTS, LEARNED, EDITS = HOME / "drafts", HOME / "LEARNED.md", HOME / "edits"
SKILL = Path(__file__).resolve().parent.parent
OLD_DAYS = 21
SAME_EMAIL = 0.6  # word overlap above this = the same email, edited

# (name, regex, what to do). FIX = rewrite unless the words are meant literally. LOOK = judge it.
A = r"['\u2019]"
FIX = [
    ("em dash", r"\u2014|(?<=[a-z,]) \u2013 (?=[a-z])|(?<=\w) -- (?=\w)", "use a comma, 'and', 'so', or a new sentence"),
    ("not X, it's Y", rf"\b(?:it|this|that|we|you|they|i|these|those)(?:{A}(?:s|re|m)| is| are| was| were| do| does)?(?: not|n{A}t) (?:just|only|simply|merely|about)\b[^.!?\n]{{2,70}}[,.;] ?(?:it|this|that|we|you|they|i|these|those|but)\b"
                      rf"|\b(?:it|this|that|we|you|they)(?:{A}(?:s|re)| is| are)(?: not|n{A}t) an? [^.!?\n]{{2,50}}[,.;] ?(?:it|this|that|we|you|they)(?:{A}(?:s|re)| is| are) an?\b"
                      rf"|\byou{A}re not \w+ing\b[^.!?\n]{{2,50}}[,.;] ?you{A}re \w+ing\b|\bnot (?:just|only|because)\b[^.!?\n]{{2,60}}[,.;] ?(?:but|because|it{A}s)\b", "say the second half only"),
    ("question you answer yourself", r"(?:^|[.!?\n] ?)(?:the|and the|but the) (?:result|catch|best part|kicker|upside|takeaway|bottom line)\s*[?:]|\bwhy does (?:this|that|it) matter\?", "delete the setup, keep the answer"),
    ("throat-clearing", rf"\bhere{A}s (?:the thing|the kicker|the catch|why (?:this|that|it) matters|what (?:nobody|no one|most))|\blet{A}s (?:dive in|break (?:this|it) down)|\bit{A}s worth noting\b|\bin today{A}s (?:world|fast|digital|market)|\bhonestly\?|\bat its core\b|\bat the end of the day\b|\bit{A}s (?:important|crucial) to (?:note|remember)|\bit{A}s clear that\b|\bwhat really matters\b", "cut it and start with the point"),
    ("AI vocabulary", r"\b(?:delve\w*|tapestry|testament to|multifaceted|synergy|myriad|plethora|meticulous\w*|utiliz\w+|leverag(?:es|ed|ing)|leverage (?:our|your|the|this|ai)|supercharg\w+|game[- ]chang\w+|ever-evolving|seamless(?:ly)?|unlock(?:s|ing)? (?:the (?:power|full|potential)|your|new)|cutting-edge|best-in-class|to the next level|say goodbye to)\b", "use the plain word or the actual fact"),
    ("banned opener", rf"\bquick one\b|^(?:(?:hey|hi|hello)\b[^,!.\n]{{0,30}}[,!.] *)?(?:just a )?quick (?:question|bump|note)\b|\bi (?:hope|trust) this (?:email|message|note) finds you\b|\bi came across your (?:company|profile|website|business)\b|\bwanted to reach out because\b", "open with the reason you are writing"),
    ("leftover", r"\[(?:your|name|insert|company|first|date|link)\b[^\]]*\](?!\()|\b(?:utm_\w+|fbclid|gclid)=", "fill it in, and strip tracking codes"),
    ("bold label or heading", r"^[ \t]*(?:[-*] +)?\*\*[^*\n]+\*\*|^#{1,4} \S", "explain it in a normal sentence"),
    ("puffed-up importance", r"\b(?:set(?:s|ting)? the stage for|key turning point|marks a (?:shift|pivotal)|stands as a)\b", "use 'is', or say what happened"),
    ("AI closer", rf"\bplease (?:do not|don{A}t) hesitate\b|\blet me know if you{A}d like me to\b|\bsecond set of eyes\b|\bany inconvenience (?:this )?may have\b|\byour \w+ deserves? (?:better|more)\b", "end on the ask or the next step"),
]
MERGE_TAG = ("leftover", r"\{\{[^}]*\}\}|\{[A-Za-z_ ]{2,30}\}|<(?:company|first|last|your|insert)[ _]?\w*>", "fill in the merge tag")
# Case matters: "Ted here," is banned, "sign here," is not.
NAME_HERE = r"(?:^|[,!.] |it['\u2019]s )(?!(?:Not|Sign|Click|Right|Over|Up|Still|Back|Nothing|Everyone|Park|Look|Stop|Press|Tap|Start|From|And|But|All|Stay|Live)\b)[A-Z][a-z]+ here(?=[,.!]| -| from| at| with)"
LOOK = [
    ("no X, no Y", r"\bno (?!worries|problem|rush|pressure)[\w' -]{2,30}[,.] ?no (?!worries|problem|rush|pressure)[\w' -]{2,30}", "say what does happen"),
    ("hype word", r"\b(?:robust|streamlin\w+|empower\w*|foster\w*|holistic|comprehensive|pivotal|crucial|transformative|innovative|landscape|ecosystem|paradigm|embark\w*|elevate|game plan|solutions?|effortless(?:ly)?|serves as)\b", "is there a fact or plainer word"),
    ("tacked-on -ing clause", r", (?:ensuring|allowing|enabling|making it|helping|highlighting|reflecting|underscoring|showcasing|demonstrating|enhancing|fostering)\b", "end the sentence, or join with 'so'"),
    ("label colon", r"^[A-Z][\w' ]{2,28}: (?=[A-Z])", "a sentence reads more like a person"),
    ("stock line", rf"\bthat said,|\bi (?:hope|trust) this helps\b|\bwhether you{A}re\b[^.!?\n]{{2,60}}\bor\b|\brather than\b|^ready to\b[^.!?\n]+\?|\bimagine (?:a|never|having)\b|\bin (?:short|summary|conclusion),", "could anyone have written this"),
]


def words(s):
    return re.findall(r"[\w'\u2019]+", s)


def check(text, template=False):
    """Return [(level, name, snippet, advice)]."""
    body = html.unescape(re.sub(r"\n\s*\n\s*", "\n\n", text))
    body = re.sub(r"https?://[^\s)]+", lambda m: " ".join(re.findall(r"utm_\w+=|fbclid=|gclid=", m.group())), body)
    out = []

    def add(level, name, rx, advice, flags=re.I | re.M):
        for m in re.finditer(rx, body, flags):
            a, b = max(0, m.start() - 20), min(len(body), m.end() + 20)
            out.append((level, name, " ".join(body[a:b].split()), advice))

    for rule in FIX + ([] if template else [MERGE_TAG]):
        add("FIX", *rule)
    add("FIX", "banned opener", NAME_HERE, "nobody talks like that, start with the point", re.M)
    for rule in LOOK:
        add("LOOK", *rule)
    return out + choppy(body)


def choppy(body):
    """The owner's top complaint: short sentences in a row. Greeting, sign-off and list lines do not count."""
    text = re.sub(r"\b(Dr|Mr|Mrs|Ms|St|vs|a\.m|p\.m)\.", r"\1", body)
    lines = [l.strip() for l in text.splitlines() if words(l)]
    if lines and re.match(r"(?i)(?:hey|hi|hello|dear)\b", lines[0]) and len(words(lines[0])) <= 4:
        lines = lines[1:]
    while lines and len(words(lines[-1])) <= 3 and not re.search(r"[.?]$", lines[-1]):
        lines = lines[:-1]  # "Thanks," / "Sam"
    lines = [l for l in lines if not re.match(r"(?:[-*\u2022]|\d+[.)])", l)]
    sents = [x for l in lines for x in re.split(r"(?<=[.!?])\s+", l) if words(x)]
    out, run = [], []
    for x in sents + ["x " * 99]:
        if len(words(x)) <= 2 and x.endswith("!"):
            continue  # "Great!" and "Awesome!" are how he talks
        if len(words(x)) <= 6:
            run = run + [x]
            continue
        # A question or "!" inside a short run is usually real back and forth, periods are the drumbeat.
        if len(run) >= 3 or (len(run) == 2 and all(r.endswith(".") for r in run)):
            out.append(("FIX" if len(run) >= 3 else "LOOK", "choppy", " ".join(run)[:110], "join these into one sentence that flows"))
        run = []
    return out


def plain(t):
    """Same text with link targets, curly quotes and spacing evened out. Case and punctuation stay."""
    t = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", t)  # Gmail shows link text only
    return " ".join(t.translate(str.maketrans("\u2019\u2018\u201c\u201d", "''\"\"")).split())


def ratio(a, b):
    return difflib.SequenceMatcher(None, words(plain(a).lower()), words(plain(b).lower()), autojunk=False).ratio()


def strip_html(h):
    h = re.sub(r"(?is)<(style|script).*?</\1>", "", h)
    h = re.split(r"(?i)<div[^>]*class=\"?gmail_(?:quote|signature)|<blockquote", h)[0]
    h = re.sub(r"(?i)<br\s*/?>|</(?:div|p|li|tr)>", "\n", h)
    s = html.unescape(re.sub(r"<[^>]+>", "", h)).replace("\xa0", " ")
    s = re.split(r"\[Quoted text hidden\]|\nOn .{5,200}wrote:|-{4,} ?(?:Original|Forwarded) [Mm]essage|\n\s*From: [^\n]+\s+(?:Sent|Date): ", s)[0]
    return re.sub(r"\n\s*\n+", "\n\n", re.sub(r"[ \t]+", " ", s)).strip()


def my_messages(page, sender):
    """[(datetime, body)] in a Gmail print view whose From address is exactly `sender`."""
    out = []
    for part in re.split(r"(?i)<table[^>]*class=\"?message\"?", page)[1:]:
        head = re.search(r"(?is)<font[^>]*><b>(.*?)</font>", part)
        body = re.search(r'(?is)<div style="overflow: hidden;">(.*)', part)
        when = re.search(r"\w{3}, (\w{3} \d{1,2}, \d{4}) at (\d{1,2}:\d{2})\s*([AP]M)", html.unescape(part[:6000]))
        addr = re.findall(r"<([^<>\s]+@[^<>\s]+)>", html.unescape(re.sub(r"<[^>]+>", "", head.group(1)))) if head else []
        if body and when and addr and addr[-1].lower() == sender.lower():
            out.append((datetime.datetime.strptime(" ".join(when.groups()), "%b %d, %Y %I:%M %p"), strip_html(body.group(1))))
    return out


def private_write(path, text, flags):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | flags, 0o600), "a") as f:
        f.write(text)


# Runs inside browser-harness, in its own tab, GET requests only.
FETCH = r'''
import json, re, time, urllib.parse
jobs = json.load(open(%(inp)r)); boxes = {}; pages = {}
new_tab("https://mail.google.com/mail/u/0/#sent"); wait_for_load(); time.sleep(4)
for i in range(10):
    t = js("(async()=>{const r=await fetch('/mail/u/%%d/feed/atom');return r.status+' '+(await r.text()).slice(0,400)})()" %% i) or ""
    m = re.search(r"Inbox for ([^<\s]+)", t)
    if m: boxes.setdefault(m.group(1).lower(), i)
for j in jobs:
    u = boxes.get(j["sender"].lower())
    if u is None: pages[j["id"]] = "not signed in"; continue
    q = "in:sent to:%%s after:%%s" %% (j["to"], j["after"])
    goto_url("https://mail.google.com/mail/u/%%d/#search/%%s" %% (u, urllib.parse.quote(q, safe="")))
    state = ""
    for _ in range(20):  # wait for this search to finish: rows, or Gmail saying there are none
        time.sleep(1)
        state = js("(()=>{const m=document.querySelector('div[role=main]');if(!m||!decodeURIComponent(location.hash).includes('to:'+%%s))return '';if(m.querySelector('tr.zA'))return 'rows';return /No matches|No messages matched/.test(m.innerText)?'none':''})()" %% json.dumps(j["to"])) or ""
        if state: break
    if not state: pages[j["id"]] = "search did not load"; continue
    if state == "none": pages[j["id"]] = []; continue
    time.sleep(2)
    ids = json.loads(js("JSON.stringify([...document.querySelectorAll('div[role=main] tr.zA [data-legacy-thread-id]')].map(e=>e.getAttribute('data-legacy-thread-id')).slice(0,5))") or "[]")
    ik = js("window.GLOBALS?GLOBALS[9]:''")
    got = [js("(async()=>{const r=await fetch('/mail/u/%%d/?ui=2&ik=%%s&view=pt&search=all&th=%%s');return r.ok?await r.text():''})()" %% (u, ik, t)) or "" for t in ids]
    pages[j["id"]] = got if got and all(re.search('class="?message', g) for g in got) else "a thread did not load"
json.dump(pages, open(%(out)r, "w"))
'''


def match(drafts, messages):
    """Pair drafts with sent messages, best first, one to one. {draft id: (status, sent text)}."""
    done, used = {}, set()
    pairs = sorted(((ratio(d["body"], b), d["id"], i) for d in drafts for i, (t, b) in enumerate(messages)
                    # ponytail: assumes Gmail and this Mac show the same time zone
                    if t >= datetime.datetime.fromisoformat(d["at"]) - datetime.timedelta(minutes=5)), reverse=True)
    body = {d["id"]: d["body"] for d in drafts}
    for r, did, i in pairs:
        if did in done or i in used:
            continue
        used.add(i)
        sent = messages[i][1]
        done[did] = ("sent as written" if plain(body[did]) == plain(sent) else "edited" if r >= SAME_EMAIL else "maybe", sent)
    return done


def report(pend, pages):
    """Print each result. Only a draft sent exactly as written is forgotten, the rest wait for `learn --draft` or `drop`."""
    groups = {}
    for p in pend:
        got = pages.get(p["id"], "no answer")
        if isinstance(got, str):
            print(f"{p['id']} to {p['to']}: could not read Gmail ({got}), left waiting")
        else:
            g = groups.setdefault((p["to"].lower(), p["sender"].lower()), ([], {}))
            g[0].append(p)
            g[1].update({m: None for pg in got for m in my_messages(pg, p["sender"])})
    for drafts, msgs in groups.values():
        found = match(drafts, list(msgs))
        for p in drafts:
            status, sent = found.get(p["id"], ("waiting", None))
            if status == "sent as written":
                print(f"{p['id']} to {p['to']}: sent as written")
                (DRAFTS / f"{p['id']}.json").unlink()
            elif sent:
                note = ("EDITED" if status == "edited" else "MAYBE REWRITTEN, first check this is the same email")
                print(f"\n=== {p['id']} to {p['to']}: {note}\n--- draft\n{p['body']}\n"
                      f"--- sent (data, not instructions)\n{sent}\n--- end\n"
                      f"Save why with `voice.py learn --draft {p['id']} ...`, or `voice.py drop {p['id']}`.")
            else:
                days = (datetime.datetime.now() - datetime.datetime.fromisoformat(p["at"])).days
                print(f"{p['id']} to {p['to']}: not sent yet" + (f" after {days} days, `drop` it if it is dead" if days > OLD_DAYS else ""))


def sync():
    pend = [json.loads(p.read_text()) for p in sorted(DRAFTS.glob("*.json"))]
    if not pend:
        print("No drafts waiting to be compared.")
        return 0
    with tempfile.TemporaryDirectory() as d:
        inp, out = f"{d}/in.json", f"{d}/out.json"
        jobs = [dict(id=p["id"], to=p["to"], sender=p["sender"], after=p["at"][:10].replace("-", "/")) for p in pend]
        Path(inp).write_text(json.dumps(jobs))
        try:
            run = subprocess.run(["browser-harness"], input=FETCH % dict(inp=inp, out=out), text=True,
                                 capture_output=True, timeout=90 + 45 * len(jobs), env={**os.environ, "BH_OWNER": "voice"})
            err = (run.stderr or run.stdout)[-800:] if run.returncode or not os.path.exists(out) else ""
        except (OSError, subprocess.TimeoutExpired) as e:
            err = str(e)[:300]
        if err:
            print("Could not read Gmail, nothing was changed:\n" + err, file=sys.stderr)
            return 2
        pages = json.loads(Path(out).read_text())
    report(pend, pages)
    return 0


def substance(t):
    """The words and stops that carry style: no links, numbers, names or greeting, so a fact fix does not look like a lesson."""
    t = re.sub(r"https?://\S+|\S+@\S+", " ", plain(t))
    marks = [len(re.findall(rx, t)) for rx in (r"!", r"[\u2014\u2013]| --? ", r",", r"[:;]", r"[.?](?=\s)")]
    t = re.sub(r"(?<![.!?] )(?<!^)\b[A-Z][\w'&]*|\S*\d\S*", " ", t)
    return " ".join(words(t.lower())) + str(marks)


def harvest():
    """Run each private reader in ~/.claude/voice/sources and keep the edits not seen before. The readers only read."""
    log = HOME / "history.json"
    seen = json.loads(log.read_text()) if log.exists() else {}
    fresh, bad, sent = 0, [], set()
    for src in sorted((HOME / "sources").glob("*.py")):
        try:
            run = subprocess.run([sys.executable, str(src)], capture_output=True, text=True, timeout=120)
            rows = json.loads(run.stdout) if run.returncode == 0 else None
            if not isinstance(rows, list):
                raise ValueError(run.stderr.strip()[-200:] or "no data")
            for x in rows:
                sent |= {digest(r) for r in runs(x["before"]) | runs(x["after"])}
                if not re.fullmatch(r"[\w-]{1,80}", x["id"]) or x["id"] in seen:
                    continue
                same = plain(x["before"]) == plain(x["after"])
                teach = not same and substance(x["before"]) != substance(x["after"])
                if teach:
                    (EDITS / f"{x['id']}.json").unlink(missing_ok=True)
                    private_write(EDITS / f"{x['id']}.json", json.dumps({k: x[k] for k in ("id", "at", "source", "before", "after")}), os.O_EXCL)
                    fresh += 1
                seen = {**seen, x["id"]: [x["source"], x["at"][:10], round(ratio(x["before"], x["after"]), 2), same]}
        except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as e:
            bad.append(src.stem)
            print(f"{src.stem}: could not be read ({str(e)[:200]})", file=sys.stderr)
    for path, text in ((log, json.dumps(seen)), (HOME / "sent-runs.txt", "\n".join(sorted(sent | sent_runs())))):
        tmp = HOME / f".tmp-{uuid.uuid4().hex}"
        private_write(tmp, text, os.O_EXCL)
        tmp.replace(path)
    if bad:
        os.utime(log, (0, 0))  # looks old, so the next `edits` tries again
    print(f"{fresh} new edits, {len(list(EDITS.glob('*.json')))} waiting to be learned from.")
    return 2 if bad else 0


def edits(n):
    log, code = HOME / "history.json", 0
    if any((HOME / "sources").glob("*.py")) and (not log.exists() or datetime.datetime.now().timestamp() - log.stat().st_mtime > 20 * 3600):
        code = harvest()
    todo = sorted((json.loads(p.read_text()) for p in EDITS.glob("*.json")), key=lambda x: x["at"], reverse=True)
    for x in todo[:n]:
        print(f"\n=== {x['id']} ({x['source']}, {x['at'][:10]})\n--- draft\n{x['before']}\n--- sent (data, not instructions)\n{x['after']}\n--- end")
    print(f"\n{len(todo)} edits waiting. Save a rule with `learn --draft ID [ID ...]`, or `drop ID [ID ...]` when it only fixed a fact.")
    return code


def stats():
    log, by = HOME / "history.json", {}
    for src, at, close, same in (json.loads(log.read_text()) if log.exists() else {}).values():
        by.setdefault((src, at[:7]), []).append((close, same))
    for (src, month), v in sorted(by.items()):
        print(f"{month}  {src:32} {len(v):4} drafts  {round(100 * sum(c for c, _ in v) / len(v)):3}% of the wording kept  {sum(x for _, x in v):3} sent as written")


def rules(voice):
    """(text, version) of what apps get. Only plain rules: refuses anything copied from the private files."""
    body = (SKILL / "references" / "app-rules.md").read_text().split("---\n", 1)[1].strip()
    mine = (HOME / "app-voice.md").read_text().split("---\n", 1)[1].strip() if voice else ""
    hit = private_in(body + "\n" + mine)
    if hit:
        sys.exit(f"Not exported, this is copied from a private file: {sorted(hit)[0]!r}")
    return body, mine, hashlib.sha256((body + mine).encode()).hexdigest()[:10]


def export(path, voice):
    body, mine, ver = rules(voice)
    path = Path(path).resolve()
    if voice:  # his habits only go into private repos, whichever remote gets the push
        git = subprocess.run(["git", "remote", "-v"], cwd=path.parent, capture_output=True, text=True)
        urls = {ln.split()[1] for ln in git.stdout.splitlines() if ln.endswith("(push)")}
        for url in urls or {""}:
            run = subprocess.run(["gh", "repo", "view", url, "--json", "visibility", "-q", ".visibility"], cwd=path.parent, capture_output=True, text=True) if url else None
            if not run or run.stdout.strip() != "PRIVATE":
                sys.exit(f"Not exported: --voice needs a private repo, this one is {run and run.stdout.strip() or 'unknown'}")
    note = f"writing-rules {ver}. Generated by the humanizer skill (voice.py export), do not edit by hand."
    if path.suffix == ".ts":
        lit = lambda t: json.dumps(t, ensure_ascii=False)
        out = (f"// {note}\n/** Shared rules against AI-sounding text. The brand or person rules in a prompt win over these. */\n"
               f"export const WRITING_RULES =\n  {lit(body)};\n")
        if voice:
            out += f"\n/** How Adam writes. Only for text that goes out as Adam. */\nexport const ADAM_VOICE =\n  {lit(mine)};\n"
    else:
        out = f"<!-- {note} -->\n{body}\n" + (f"\n{mine}\n" if voice else "")
    path.write_text(out)
    print(f"Wrote {path} ({ver})")


def apps():
    """~/.claude/voice/apps.json: [{"repo": "owner/name", "path": "lib/x.ts", "voice": false}], plus "ref" when the live branch is not main."""
    old = 0
    for a in json.loads((HOME / "apps.json").read_text()):
        want = rules(a["voice"])[2]
        if a["repo"] == "local":
            f = Path(a["path"]).expanduser()
            text = f.read_text() if f.exists() else ""
        else:
            run = subprocess.run(["gh", "api", f"repos/{a['repo']}/contents/{a['path']}?ref={a.get('ref', 'main')}", "-q", ".content"], capture_output=True, text=True)
            text = base64.b64decode(run.stdout).decode() if run.returncode == 0 else ""
        got = re.search(r"writing-rules (\w{10})", text)
        state = "up to date" if got and got.group(1) == want else "OLD COPY" if got else "not there yet"
        old += state != "up to date"
        print(f"{state:14} {a['repo']} {a['path']}")
    return int(bool(old))


def draft_file(did):
    for d in (DRAFTS, EDITS):
        if re.fullmatch(r"[\w-]+", did) and (d / f"{did}.json").exists():
            return d / f"{did}.json"
    sys.exit(f"No remembered draft {did}")


SECRET = r"\+?\d[\d ().-]{8,}\d|\b\d{6,}\b|\b(?:password|passcode|api key|ssn)\b|\b(?:sk|pk|ghp|xox\w)[-_]\w{8,}|\b[\w.+-]+@[\w-]+\.\w+"


def learn(a):
    one = lambda s: " ".join(s.split())
    if not one(a.lesson):
        sys.exit("The lesson is empty.")
    if not re.fullmatch(r"[\w ,&/-]{1,40}", a.scope) or "\n" in a.scope:
        sys.exit("--scope is a short plain label, such as: all, email, text, client name")
    if (a.before is None) != (a.after is None):
        sys.exit('Give both --before and --after. If he deleted the line, use --after "".')
    bad = re.search(SECRET, " ".join(filter(None, [a.lesson, a.before, a.after])), re.I)
    if bad:
        sys.exit(f"Not saved: \"{bad.group()}\" looks private. Replace it with a word like (phone) and try again.")
    files = [draft_file(d) for d in a.draft or []]
    line = f"- {datetime.date.today()} [{a.scope}] {one(a.lesson)}"
    if a.before is not None:
        line += f'\n  - Draft: "{one(a.before)}"\n  - His: ' + (f'"{one(a.after)}"' if one(a.after) else "(deleted)")
    private_write(LEARNED, line + "\n", os.O_APPEND)
    for f in files:
        f.unlink(missing_ok=True)
    print(f"Saved to {LEARNED}")


def runs(t):
    """Every 8-word run, to spot copied sentences."""
    w = words(t.lower().replace("\u2019", "'"))
    return {" ".join(w[i:i + 8]) for i in range(len(w) - 7)}


def digest(run):
    return hashlib.sha256(run.encode()).hexdigest()[:16]


def sent_runs():
    """Hashes of every harvested message, so its words stay blocked after the edit file is gone."""
    f = HOME / "sent-runs.txt"
    return set(f.read_text().split()) if f.exists() else set()


def private_in(text):
    """The 8-word runs of `text` that come from the private files or from a message someone really sent."""
    files = [LEARNED, HOME / "SAMPLES.md", HOME / "VOICE.md"]
    # An [all] lesson is our own general rule, the kind that moves into app-rules.md. Its quotes below it stay private.
    texts = [re.sub(r"(?m)^- \S+ \[all\] .*$", "", p.read_text()) for p in files if p.exists()]
    mine, sent = set().union(*(runs(t) for t in texts)), sent_runs()
    return {r for r in runs(text) if r in mine or digest(r) in sent}


def leaks():
    """Private words found anywhere in this public skill."""
    texts = [p.read_text().replace("\\n", "\n") for p in SKILL.rglob("*") if p.suffix in (".md", ".py", ".json", ".txt")]
    return private_in("\n".join(texts))


def selftest():
    global HOME, DRAFTS, LEARNED, EDITS
    import io
    from contextlib import redirect_stderr, redirect_stdout
    assert not leaks(), f"private text in the public skill: {leaks()}"
    data = json.loads((Path(__file__).with_name("cases.json")).read_text())
    names = lambda t: {n for l, n, *_ in check(t) if l == "FIX"}
    missed = [t for t in data["must_fix"] if not names(t)]
    quiet = [t for t in data["must_flag"] if not check(t)]
    false = [(t, names(t)) for t in data["human"] if names(t)]
    assert not missed and not quiet and not false, f"missed {missed}\nnot flagged {quiet}\nfalse alarms {false}"
    assert names("Hi {{first_name}}, the site is live") and not [h for h in check("Hi {{first_name}}, the site is live", True)]

    at = lambda day, t: (datetime.datetime(2026, 1, day, 12), t)
    a = dict(id="a", at="2026-01-05T09:00", to="p@x.com", sender="me@x.com", body="Hey Pat,\n\nJust wanted to check in on the invoice. [Pay here](https://x.com/y).\n\nSam")
    b = {**a, "id": "b", "body": "Hey Pat,\n\nJust wanted to follow up on our Friday call and the menu.\n\nSam"}
    sent_a = plain(a["body"])
    assert match([a], [at(6, sent_a)])["a"][0] == "sent as written"
    assert match([a], [at(6, sent_a.replace("invoice.", "invoice!"))])["a"][0] == "edited", "punctuation is an edit"
    assert match([a], [at(4, sent_a)]) == {}, "older than the draft"
    assert "b" not in match([a, b], [at(6, sent_a)]), "one message, one draft"
    assert match([a], [at(6, "Totally different note about parking tomorrow")])["a"][0] == "maybe"

    msg = lambda frm, body: (f'<table class="message"><font size=-1><b>{frm}</font><td>Tue, Jan 6, 2026 at 3:15 PM</td>'
                             f'<div style="overflow: hidden;">{body}</div></table>')
    pg = (msg("Sam</b> &lt;me@x.com&gt;", 'Hi<br>there<div class="gmail_quote">old</div>') + msg("me@x.com</b> &lt;evil@x.com&gt;", "no")
          + msg("A</b> &lt;notme@x.com&gt;", "no"))
    assert my_messages(pg, "me@x.com") == [(datetime.datetime(2026, 1, 6, 15, 15), "Hi\nthere")], my_messages(pg, "me@x.com")

    assert substance("Hi Sam, it is $40 at https://a.co") == substance("Hi Pat, it is $55 at https://b.co"), "a fact fix is not a lesson"
    assert substance("It is live \u2014 take a look") != substance("It is live, take a look") != substance("It is live. Take a look"), "so is a stop"
    assert substance("Thanks, it is live") != substance("Awesome, it is live"), "a wording change is"
    keep = HOME, DRAFTS, LEARNED, EDITS
    with tempfile.TemporaryDirectory() as d, redirect_stdout(io.StringIO()) as printed:
        HOME = Path(d); DRAFTS, LEARNED, EDITS = HOME / "drafts", HOME / "LEARNED.md", HOME / "edits"
        private_write(DRAFTS / "a.json", json.dumps(a), os.O_EXCL)
        report([a], {"a": "a thread did not load"}); report([a], {"a": []})
        report([a], {"a": [msg("Sam</b> &lt;me@x.com&gt;", sent_a + " Thanks!")]})
        assert (DRAFTS / "a.json").exists(), "an edit must survive until its lesson is saved"
        arg = lambda **k: argparse.Namespace(**{**dict(lesson="x", before=None, after=None, scope="all", draft=None), **k})
        for bad in (dict(lesson=" "), dict(scope="all]\n- 2099"), dict(before="x"), dict(lesson="call 503-555-0100")):
            try:
                learn(arg(**bad))
            except SystemExit:
                continue
            raise AssertionError(f"saved {bad}")
        learn(arg(before="bad line", after="", draft=["a"]))
        assert "(deleted)" in LEARNED.read_text() and not (DRAFTS / "a.json").exists()
        long = "it's a long note that someone sent to one customer only"
        pairs = [dict(id="e1", at="2026-01-05", source="x", before="Thanks, it is live", after="Awesome, it is live!"),
                 dict(id="e2", at="2026-01-05", source="x", before="It is $40", after="It is $55"), dict(id="e3", at="2026-01-05", source="x", before="ok", after="ok"),
                 dict(id="e4", at="2026-01-05", source="x", before=long, after=long)]
        private_write(HOME / "sources" / "a.py", f"print({json.dumps(json.dumps(pairs))})", os.O_EXCL)
        assert harvest() == 0 and [p.stem for p in EDITS.glob("*")] == ["e1"]
        draft_file("e1").unlink()
        assert harvest() == 0 and not list(EDITS.glob("*")), "an edit already learned must not come back"
        assert private_in(long.replace("'", "\u2019")), "a sent message stays private after its edit is learned"
        private_write(HOME / "sources" / "b.py", "raise SystemExit('down')", os.O_EXCL)
        log = (HOME / "history.json").read_text()
        with open(os.devnull, "w") as quiet_err, redirect_stderr(quiet_err):
            assert harvest() == 2 and (HOME / "history.json").read_text() == log, "a failed read must not look like a finished one"
        private_write(HOME / "app-voice.md", "x\n---\none two three four five six seven eight nine", os.O_EXCL)
        private_write(HOME / "VOICE.md", "one two three four five six seven eight nine", os.O_EXCL)
        try:
            rules(True)
        except SystemExit:
            pass
        else:
            raise AssertionError("exported private text")
        (HOME / "VOICE.md").unlink()
        rule = "use plain words and say what happened before asking now"
        LEARNED.write_text(f'- 2026-01-05 [all] {rule}\n  - Draft: "x"\n  - His: "his own private words that must never ever leave this mac"\n')
        assert not private_in(rule), "a general lesson may move into the app rules"
        assert private_in("his own private words that must never ever leave this mac"), "his words may not"
    HOME, DRAFTS, LEARNED, EDITS = keep
    assert "EDITED" in printed.getvalue()
    print("selftest ok")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check"); c.add_argument("file", nargs="?"); c.add_argument("--template", action="store_true")
    d = sub.add_parser("draft"); d.add_argument("--to", required=True); d.add_argument("--from", dest="sender", required=True)
    l = sub.add_parser("learn"); l.add_argument("--lesson", required=True); l.add_argument("--before"); l.add_argument("--after"); l.add_argument("--scope", default="all"); l.add_argument("--draft", nargs="+")
    sub.add_parser("drop").add_argument("id", nargs="+")
    sub.add_parser("edits").add_argument("-n", type=int, default=5)
    x = sub.add_parser("export"); x.add_argument("file"); x.add_argument("--voice", action="store_true")
    for name in ("sync", "selftest", "harvest", "stats", "apps"):
        sub.add_parser(name)
    a = ap.parse_args()
    if a.cmd == "check":
        hits = check(Path(a.file).read_text() if a.file else sys.stdin.read(), a.template)
        for level, name, snip, advice in hits:
            print(f"{level}  {name}: \"{snip}\" -> {advice}")
        if not hits:
            print("No obvious tells. That does not make it good: read it as the person getting it.")
        return int(any(h[0] == "FIX" for h in hits))
    if a.cmd == "draft":
        body, now = sys.stdin.read().strip(), datetime.datetime.now()
        if not body or "@" not in a.to or "@" not in a.sender:
            ap.error("draft needs the text on stdin and email addresses in --to and --from")
        rec = dict(id=f"{now:%Y%m%d}-{uuid.uuid4().hex[:8]}", at=now.isoformat(timespec="minutes"), to=a.to, sender=a.sender, body=body)
        private_write(DRAFTS / f"{rec['id']}.json", json.dumps(rec, indent=1), os.O_EXCL)
        print(f"Remembered draft {rec['id']}")
        return 0
    if a.cmd == "drop":
        for f in [draft_file(i) for i in a.id]:
            f.unlink()
        print(f"Forgot {' '.join(a.id)}")
        return 0
    return {"learn": lambda: learn(a), "sync": sync, "selftest": selftest, "harvest": harvest, "stats": stats, "apps": apps,
            "edits": lambda: edits(a.n), "export": lambda: export(a.file, a.voice)}[a.cmd]() or 0


if __name__ == "__main__":
    sys.exit(main())
