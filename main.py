import hashlib, hmac, json, os, secrets, time, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone
from typing import Literal
from uuid import UUID
import psycopg
from psycopg.rows import dict_row
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from runner import make_router

load_dotenv()
DB = os.environ["DATABASE_URL"]
ADMIN_SESSION_SECRET = os.getenv("ADMIN_SESSION_SECRET") or os.getenv("ADMIN_PASSWORD")
if not ADMIN_SESSION_SECRET:
    raise RuntimeError("Set ADMIN_SESSION_SECRET to sign admin session cookies.")
ON_VERCEL = bool(os.getenv("VERCEL"))
SECURE = ON_VERCEL or os.getenv("SECURE_COOKIES") == "1"

def db():   # prepare_threshold=None works with Neon's pooled connection
    return psycopg.connect(DB, row_factory=dict_row, prepare_threshold=None)

def sign(sid, until):
    return hmac.new(ADMIN_SESSION_SECRET.encode(), f"{sid}.{until}".encode(), "sha256").hexdigest()

def is_admin(sid, cookie):
    until, _, mac = cookie.partition(".")
    return until.isdigit() and int(until) > time.time() and hmac.compare_digest(mac.encode(), sign(sid, until).encode())

app = FastAPI()

@app.middleware("http")
async def session(request: Request, call_next):
    sid = request.cookies.get("sid")
    request.state.sid = sid or secrets.token_urlsafe(32)
    request.state.admin = is_admin(request.state.sid, request.cookies.get("adm", ""))
    origin = request.headers.get("origin")   # blocks posts from other sites and from the code sandbox
    if request.method == "POST" and origin and urllib.parse.urlparse(origin).netloc != request.headers.get("host"):
        return JSONResponse({"detail": "Request blocked."}, 403)
    response = await call_next(request)
    if not sid:
        response.set_cookie("sid", request.state.sid, httponly=True, samesite="lax",
                            secure=SECURE, max_age=7 * 86400)
    return response

def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()

def pass_hash(passcode, code):
    return hashlib.scrypt(passcode.encode(), salt=code.encode(), n=2**14, r=8, p=1).hex()

def limit(request, name, n):   # stored in Neon: serverless instances share no memory
    ip = request.client.host if request.client else "?"
    if ON_VERCEL:
        ip = request.headers.get("x-forwarded-for", ip).split(",")[0].strip()
    key = sha(f"{name}:{ip}")
    with db() as c:
        c.execute("DELETE FROM hits WHERE at < now() - interval '1 minute'")
        if c.execute("SELECT count(*) AS n FROM hits WHERE key=%s", (key,)).fetchone()["n"] >= n:
            raise HTTPException(429, "Too many tries. Wait a minute.")
        c.execute("INSERT INTO hits (key) VALUES (%s)", (key,))

def human(token):
    data = urllib.parse.urlencode({"secret": os.environ["TURNSTILE_SECRET"], "response": token}).encode()
    with urllib.request.urlopen("https://challenges.cloudflare.com/turnstile/v0/siteverify", data, timeout=10) as r:
        if not json.load(r).get("success"):
            raise HTTPException(400, "Captcha failed. Try again.")

def get_room(c, code, lock=False):
    q = "SELECT * FROM rooms WHERE code=%s AND expires_at > now()" + (" FOR UPDATE" if lock else "")
    room = c.execute(q, (code,)).fetchone()
    if not room:
        raise HTTPException(404, "This room has expired or does not exist.")
    return room

def get_member(c, room, sid):
    return c.execute("SELECT * FROM members WHERE room_id=%s AND session_hash=%s",
                     (room["id"], sha(sid))).fetchone()

def touch(c, room, sid):   # heartbeat: open rooms poll every few seconds
    c.execute("""UPDATE members SET seen_at=now() WHERE room_id=%s AND session_hash=%s
        AND seen_at < now() - interval '30 seconds'""", (room["id"], sha(sid)))

def drop_idle(c, room_id=None):   # frees slots left by closed tabs
    scope, args = ("AND room_id=%s", (room_id,)) if room_id else ("", ())
    gone = c.execute("DELETE FROM members WHERE seen_at < now() - interval '5 minutes' " + scope, args)
    if gone.rowcount:
        c.execute("""UPDATE members SET role='leader' WHERE id IN (SELECT DISTINCT ON (room_id) id
            FROM members m WHERE NOT EXISTS (SELECT 1 FROM members l WHERE l.room_id=m.room_id AND l.role='leader')
            ORDER BY room_id, joined_at)""")

def touch_admin_presence(c, room, sid):
    session_hash = sha(sid)
    inserted = c.execute("""INSERT INTO admin_visitors (room_id,session_hash,username)
        VALUES (%s,%s,'kyo') ON CONFLICT (room_id,session_hash) DO NOTHING""",
        (room["id"], session_hash)).rowcount == 1
    visitor = c.execute("""SELECT id::text AS id, seen_at < now() - interval '15 seconds' AS stale
        FROM admin_visitors WHERE room_id=%s AND session_hash=%s FOR UPDATE""",
        (room["id"], session_hash)).fetchone()
    if not visitor:
        raise HTTPException(500, "Could not register admin room presence.")
    if not inserted and visitor["stale"]:
        c.execute("UPDATE admin_visitors SET entered_at=now(), seen_at=now() WHERE id=%s",
                  (visitor["id"],))
    else:
        c.execute("UPDATE admin_visitors SET seen_at=now() WHERE id=%s", (visitor["id"],))
    return visitor["id"]

def add_member(c, room, sid, nickname, role):
    used = {r["slot"] for r in c.execute("SELECT slot FROM members WHERE room_id=%s", (room["id"],))}
    free = [s for s in (1, 2, 3, 4) if s not in used]
    if not free:
        raise HTTPException(409, "This room already has 4 coders.")
    c.execute("INSERT INTO members (room_id, session_hash, nickname, role, slot) VALUES (%s,%s,%s,%s,%s)",
              (room["id"], sha(sid), nickname, role, free[0]))

class Join(BaseModel):
    nickname: str = Field(min_length=1, max_length=24)
    passcode: str = Field("", max_length=64)
    captcha: str = Field(max_length=2048)

class Create(Join):
    name: str = Field(min_length=1, max_length=40)
    private: bool = False

class Save(BaseModel):
    content: str = Field(max_length=50000)

class Action(BaseModel):
    action: str
    slot: int = 0
    member_id: UUID | None = None

class ChaosAction(BaseModel):
    action: Literal["start", "stop", "level", "vote", "theme"]
    level: Literal["mild", "wild"] | None = None
    theme: str | None = Field(default=None, max_length=24)

class Admin(BaseModel):
    username: str = Field(min_length=1, max_length=24)
    password: str = Field(min_length=12, max_length=200)

class Life(BaseModel):
    minutes: int = Field(ge=10, le=10080)

class RoomExtension(BaseModel):
    minutes: int = Field(ge=1, le=10080)

CHAOS_THEMES = (
    "neon", "dusk", "forest", "petal", "sage", "linen", "crimson",
    "harvest", "rosewood", "coastal", "amethyst", "chaos",
    "aurora", "sunset", "mauve-glow", "luigi",
)

def chaos_interval(level):
    return 60 if level == "mild" else 30

def chaos_options(current):
    choices = [theme for theme in CHAOS_THEMES if theme != current]
    return secrets.SystemRandom().sample(choices, min(3, len(choices)))

def advance_chaos(c, room, now, event=False):
    options = [theme for theme in (room["chaos_options"] or []) if theme in CHAOS_THEMES]
    if not options:
        options = chaos_options(room["chaos_theme"])
    rows = c.execute("""SELECT theme, count(*) AS votes FROM chaos_votes
        WHERE room_id=%s AND theme=ANY(%s) GROUP BY theme""", (room["id"], options)).fetchall()
    counts = {row["theme"]: row["votes"] for row in rows}
    highest = max(counts.values(), default=0)
    leaders = [theme for theme in options if counts.get(theme, 0) == highest]
    selected = secrets.choice(leaders)
    locked = highest > 0
    next_options = [] if locked else chaos_options(selected)
    c.execute("""UPDATE rooms SET chaos_theme=%s, chaos_options=%s, chaos_next_at=%s,
        chaos_event_at=%s WHERE id=%s""",
        (selected, next_options, None if locked else now + timedelta(seconds=chaos_interval(room["chaos_level"])),
         now if event else room["chaos_event_at"], room["id"]))
    c.execute("DELETE FROM chaos_votes WHERE room_id=%s", (room["id"],))

def chaos_event(c, room_id):
    room = c.execute("SELECT * FROM rooms WHERE id=%s FOR UPDATE", (room_id,)).fetchone()
    if (not room or "chaos_enabled" not in room or not room["chaos_enabled"]
            or room["chaos_level"] != "wild" or not room["chaos_next_at"]):
        return
    now = datetime.now(timezone.utc)
    if room["chaos_event_at"] and now - room["chaos_event_at"] < timedelta(seconds=5):
        return
    advance_chaos(c, room, now, event=True)

@app.get("/api/config")
def config(request: Request):
    return {"sitekey": os.environ["TURNSTILE_SITE_KEY"], "admin": request.state.admin}

@app.get("/api/rooms")
def rooms(request: Request):
    with db() as c:
        c.execute("DELETE FROM rooms WHERE expires_at <= now()")   # no background task on Vercel
        drop_idle(c)
        return c.execute("""SELECT r.code, r.name, r.is_private, count(m.id) AS people
            FROM rooms r LEFT JOIN members m ON m.room_id=r.id
            WHERE r.expires_at > now() AND (NOT r.is_private OR %s)
            GROUP BY r.id ORDER BY r.created_at DESC LIMIT 50""", (request.state.admin,)).fetchall()

@app.get("/api/admin/rooms")
def admin_rooms(request: Request):
    if not request.state.admin:
        raise HTTPException(403, "Admins only.")
    with db() as c:
        c.execute("DELETE FROM rooms WHERE expires_at <= now()")
        drop_idle(c)
        rows = c.execute("""SELECT r.code, r.name, r.is_private, r.expires_at,
                m.id::text AS member_id, m.slot, m.nickname, m.role
            FROM rooms r LEFT JOIN members m ON m.room_id=r.id
            WHERE r.expires_at > now()
            ORDER BY r.created_at DESC, m.slot""").fetchall()
    rooms_by_code = {}
    for row in rows:
        room = rooms_by_code.setdefault(row["code"], {
            "code": row["code"], "name": row["name"], "is_private": row["is_private"],
            "expires_at": row["expires_at"], "members": [],
        })
        if row["member_id"]:
            room["members"].append({
                "id": row["member_id"], "slot": row["slot"],
                "nickname": row["nickname"], "role": row["role"],
            })
    for room in rooms_by_code.values():
        room["member_count"] = len(room["members"])
    return list(rooms_by_code.values())

@app.post("/api/admin/rooms/{code}/extend")
def extend_room(code: str, body: RoomExtension, request: Request):
    if not request.state.admin:
        raise HTTPException(403, "Admins only.")
    with db() as c:
        room = get_room(c, code, lock=True)
        updated = c.execute("""UPDATE rooms
            SET expires_at=expires_at + make_interval(mins => %s)
            WHERE id=%s RETURNING expires_at""", (body.minutes, room["id"])).fetchone()
    return {"expires_at": updated["expires_at"]}

@app.post("/api/rooms")
def create(body: Create, request: Request):
    limit(request, "create", 3)
    human(body.captcha)
    code = secrets.token_urlsafe(9)
    hashed = pass_hash(body.passcode, code) if body.passcode else None
    with db() as c:
        room = c.execute("""INSERT INTO rooms (code,name,is_private,passcode_hash,expires_at)
            SELECT %s,%s,%s,%s, now() + make_interval(mins => room_lifespan_minutes) FROM app_settings
            RETURNING *""", (code, body.name, body.private, hashed)).fetchone()
        add_member(c, room, request.state.sid, body.nickname, "leader")
    return {"code": code}

@app.post("/api/rooms/{code}/join")
def join(code: str, body: Join, request: Request):
    limit(request, "join", 10)
    human(body.captcha)
    sid = request.state.sid
    with db() as c:
        room = get_room(c, code, lock=True)
        touch(c, room, sid)
        drop_idle(c, room["id"])
        if get_member(c, room, sid):
            return {"code": code}
        if c.execute("SELECT 1 FROM bans WHERE room_id=%s AND session_hash=%s", (room["id"], sha(sid))).fetchone():
            raise HTTPException(403, "You were removed from this room.")
        if room["passcode_hash"] and not hmac.compare_digest(room["passcode_hash"], pass_hash(body.passcode, code)):
            raise HTTPException(403, "Wrong passcode.")
        empty = not c.execute("SELECT 1 FROM members WHERE room_id=%s", (room["id"],)).fetchone()
        add_member(c, room, sid, body.nickname, "leader" if empty else "user")
        chaos_event(c, room["id"])
    return {"code": code}

@app.get("/api/rooms/{code}")
def state(code: str, request: Request):
    admin = request.state.admin
    with db() as c:
        room = get_room(c, code)
        me = get_member(c, room, request.state.sid)
        if not me and not admin:
            return {"joinRequired": True}
        now = datetime.now(timezone.utc)
        chaos_available = "chaos_enabled" in room
        if chaos_available and room["chaos_enabled"] and room["chaos_next_at"] and room["chaos_next_at"] <= now:
            room = c.execute("SELECT * FROM rooms WHERE id=%s FOR UPDATE", (room["id"],)).fetchone()
            if not room:
                raise HTTPException(404, "This room has expired or does not exist.")
            if room["chaos_enabled"] and room["chaos_next_at"] and room["chaos_next_at"] <= now:
                advance_chaos(c, room, now)
                room = c.execute("SELECT * FROM rooms WHERE id=%s", (room["id"],)).fetchone()
        touch(c, room, request.state.sid)
        drop_idle(c, room["id"])
        me = get_member(c, room, request.state.sid)
        if not me and not admin:
            return {"joinRequired": True}
        admin_visitor_id = touch_admin_presence(c, room, request.state.sid) if admin else None
        c.execute("DELETE FROM admin_visitors WHERE room_id=%s AND seen_at <= now() - interval '15 seconds'",
                  (room["id"],))
        admin_visitors = c.execute("""SELECT id::text AS id, username, entered_at
            FROM admin_visitors WHERE room_id=%s AND seen_at > now() - interval '15 seconds'
            ORDER BY entered_at""", (room["id"],)).fetchall()
        members = c.execute("""SELECT slot,nickname,role,can_save,content,id::text AS id
            FROM members WHERE room_id=%s ORDER BY slot""", (room["id"],)).fetchall()
        if chaos_available:
            vote_rows = c.execute("""SELECT member_id::text AS member_id, theme FROM chaos_votes
                WHERE room_id=%s""", (room["id"],)).fetchall() if room["chaos_enabled"] else []
            vote_counts = {theme: 0 for theme in room["chaos_options"]}
            my_vote = None
            for vote in vote_rows:
                if vote["theme"] in vote_counts:
                    vote_counts[vote["theme"]] += 1
                    if me and vote["member_id"] == str(me["id"]):
                        my_vote = vote["theme"]
            chaos = {
                "available": True, "enabled": room["chaos_enabled"], "level": room["chaos_level"],
                "theme": room["chaos_theme"], "nextAt": room["chaos_next_at"],
                "locked": bool(room["chaos_enabled"] and room["chaos_next_at"] is None),
                "options": room["chaos_options"], "votes": vote_counts,
                "myVote": my_vote, "activation": room["chaos_activation"],
                "canControl": bool(me and me["role"] == "leader"),
            }
        else:
            chaos = {
                "available": False, "enabled": False, "level": "mild", "theme": "neon",
                "nextAt": None, "locked": False, "options": [], "votes": {}, "myVote": None,
                "activation": 0, "canControl": False,
            }
    return {"name": room["name"], "pinned": room["pinned_slot"], "expires": room["expires_at"],
            "me": me and me["slot"], "leader": bool(me and me["role"] == "leader"),
            "admin": admin, "members": members, "chaos": chaos,
            "adminVisitors": admin_visitors, "adminVisitorId": admin_visitor_id}

@app.post("/api/rooms/{code}/save")
def save(code: str, body: Save, request: Request):
    with db() as c:
        room = get_room(c, code, lock=True)
        me = get_member(c, room, request.state.sid)
        if not me or not me["can_save"]:
            raise HTTPException(403, "Saving is turned off for you.")
        c.execute("UPDATE members SET content=%s, saved_at=now() WHERE id=%s", (body.content, me["id"]))
        chaos_event(c, room["id"])
    return {}

@app.post("/api/rooms/{code}/chaos")
def chaos_action(code: str, body: ChaosAction, request: Request):
    with db() as c:
        room = get_room(c, code, lock=True)
        me = get_member(c, room, request.state.sid)
        if not me:
            raise HTTPException(403, "Join this room first.")
        if "chaos_enabled" not in room:
            raise HTTPException(503, "Apply the latest database migration to enable Chaos Mode.")
        if body.action == "theme":
            if not room["chaos_enabled"]:
                raise HTTPException(409, "Chaos mode is not active.")
            if body.theme not in CHAOS_THEMES:
                raise HTTPException(409, "That palette is not available in Chaos Mode.")
            c.execute("""UPDATE rooms SET chaos_theme=%s, chaos_options=ARRAY[]::text[],
                chaos_next_at=NULL WHERE id=%s""", (body.theme, room["id"]))
            c.execute("DELETE FROM chaos_votes WHERE room_id=%s", (room["id"],))
            return {"ok": True}
        if body.action == "vote":
            if not room["chaos_enabled"]:
                raise HTTPException(409, "Chaos mode is not active.")
            if room["chaos_next_at"] is None:
                raise HTTPException(409, "The winning palette is locked until Chaos Mode is stopped.")
            now = datetime.now(timezone.utc)
            if room["chaos_next_at"] and room["chaos_next_at"] <= now:
                advance_chaos(c, room, now)
                room = c.execute("SELECT * FROM rooms WHERE id=%s", (room["id"],)).fetchone()
            if room["chaos_next_at"] is None:
                raise HTTPException(409, "The winning palette is locked until Chaos Mode is stopped.")
            if body.theme not in room["chaos_options"]:
                raise HTTPException(409, "That palette is no longer in this vote.")
            c.execute("""INSERT INTO chaos_votes (room_id, member_id, theme) VALUES (%s,%s,%s)
                ON CONFLICT (room_id, member_id) DO UPDATE SET theme=EXCLUDED.theme""",
                (room["id"], me["id"], body.theme))
            return {"ok": True}
        if me["role"] != "leader":
            raise HTTPException(403, "Only the room leader can control Chaos Mode.")
        now = datetime.now(timezone.utc)
        if body.action == "start":
            if not room["chaos_enabled"]:
                level = body.level or "mild"
                c.execute("""UPDATE rooms SET chaos_enabled=true, chaos_level=%s, chaos_theme='chaos',
                    chaos_options=%s, chaos_next_at=%s, chaos_event_at=NULL,
                    chaos_activation=chaos_activation+1 WHERE id=%s""",
                    (level, chaos_options("chaos"), now + timedelta(seconds=chaos_interval(level)), room["id"]))
                c.execute("DELETE FROM chaos_votes WHERE room_id=%s", (room["id"],))
        elif body.action == "stop":
            c.execute("""UPDATE rooms SET chaos_enabled=false, chaos_next_at=NULL,
                chaos_options=ARRAY[]::text[], chaos_event_at=NULL WHERE id=%s""", (room["id"],))
            c.execute("DELETE FROM chaos_votes WHERE room_id=%s", (room["id"],))
        elif body.action == "level":
            level = body.level or "mild"
            c.execute("""UPDATE rooms SET chaos_level=%s,
                chaos_next_at=CASE WHEN chaos_enabled AND chaos_next_at IS NOT NULL THEN %s ELSE chaos_next_at END
                WHERE id=%s""",
                (level, now + timedelta(seconds=chaos_interval(level)), room["id"]))
    return {"ok": True}

@app.post("/api/rooms/{code}/action")
def action(code: str, body: Action, request: Request):
    admin = request.state.admin
    with db() as c:
        room = get_room(c, code, lock=True)
        me = get_member(c, room, request.state.sid)
        rid = room["id"]
        if body.action == "leave" and me:
            c.execute("DELETE FROM members WHERE id=%s", (me["id"],))
            if me["role"] == "leader":
                c.execute("""UPDATE members SET role='leader' WHERE id=(SELECT id FROM members
                    WHERE room_id=%s ORDER BY joined_at LIMIT 1)""", (rid,))
        elif body.action == "pin" and admin:
            pin = None if room["pinned_slot"] == body.slot or body.slot not in (1, 2, 3, 4) else body.slot
            c.execute("UPDATE rooms SET pinned_slot=%s WHERE id=%s", (pin, rid))
        elif body.action == "delete" and admin:
            c.execute("DELETE FROM rooms WHERE id=%s", (rid,))
        elif body.action in ("kick", "ban", "lock") and (admin or (me and me["role"] == "leader")):
            if body.action == "ban" and not admin:
                raise HTTPException(403, "Only admins can ban coders.")
            if body.member_id:
                target = c.execute("SELECT * FROM members WHERE room_id=%s AND id=%s",
                                   (rid, body.member_id)).fetchone()
            else:
                target = c.execute("SELECT * FROM members WHERE room_id=%s AND slot=%s",
                                   (rid, body.slot)).fetchone()
            if not target or (target["role"] == "leader" and not admin):
                raise HTTPException(403, "You can't do that to this coder.")
            if body.action == "lock":
                c.execute("UPDATE members SET can_save = NOT can_save WHERE id=%s", (target["id"],))
            else:
                if body.action == "ban":
                    c.execute("INSERT INTO bans (room_id,session_hash) VALUES (%s,%s) ON CONFLICT DO NOTHING",
                              (rid, target["session_hash"]))
                c.execute("DELETE FROM members WHERE id=%s", (target["id"],))
                if target["role"] == "leader":
                    c.execute("""UPDATE members SET role='leader' WHERE id=(SELECT id FROM members
                        WHERE room_id=%s ORDER BY joined_at LIMIT 1)""", (rid,))
        else:
            raise HTTPException(403, "Not allowed.")
    return {}

@app.post("/api/admin")
def admin_login(body: Admin, request: Request, response: Response):
    limit(request, "admin", 5)
    username = body.username.strip().lower()
    if username != "kyo":
        raise HTTPException(403, "Wrong password.")
    with db() as c:
        credential = c.execute("""SELECT password_hash,
                crypt(encode(digest(%s, 'sha256'), 'hex'), password_hash) AS verified_hash
            FROM admin_credentials WHERE username=%s""", (body.password, username)).fetchone()
    if not credential or not hmac.compare_digest(credential["password_hash"], credential["verified_hash"]):
        raise HTTPException(403, "Wrong password.")
    until = str(int(time.time()) + 8 * 3600)
    response.set_cookie("adm", f"{until}.{sign(request.state.sid, until)}", max_age=8 * 3600,
                        httponly=True, samesite="strict", secure=SECURE)
    return {}

@app.post("/api/admin/lifespan")
def set_life(body: Life, request: Request):
    if not request.state.admin:
        raise HTTPException(403, "Admins only.")
    with db() as c:
        c.execute("UPDATE app_settings SET room_lifespan_minutes=%s", (body.minutes,))
    return {}

app.include_router(make_router(db, get_room, get_member, limit, on_run=chaos_event))

if ON_VERCEL:   # fallback in case "/" is not served from public/
    @app.get("/")
    def home():
        return RedirectResponse("/index.html")
else:
    app.mount("/", StaticFiles(directory="public", html=True))
