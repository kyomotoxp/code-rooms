import hashlib, hmac, json, os, secrets, time, urllib.parse, urllib.request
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
ADMIN_PASSWORD = os.environ["ADMIN_PASSWORD"]
ON_VERCEL = bool(os.getenv("VERCEL"))
SECURE = ON_VERCEL or os.getenv("SECURE_COOKIES") == "1"

def db():   # prepare_threshold=None works with Neon's pooled connection
    return psycopg.connect(DB, row_factory=dict_row, prepare_threshold=None)

def sign(sid, until):
    return hmac.new(ADMIN_PASSWORD.encode(), f"{sid}.{until}".encode(), "sha256").hexdigest()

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

class Admin(BaseModel):
    password: str = Field(max_length=200)

class Life(BaseModel):
    minutes: int = Field(ge=10, le=10080)

@app.get("/api/config")
def config(request: Request):
    return {"sitekey": os.environ["TURNSTILE_SITE_KEY"], "admin": request.state.admin}

@app.get("/api/rooms")
def rooms(request: Request):
    with db() as c:
        c.execute("DELETE FROM rooms WHERE expires_at <= now()")   # no background task on Vercel
        return c.execute("""SELECT r.code, r.name, r.is_private, count(m.id) AS people
            FROM rooms r LEFT JOIN members m ON m.room_id=r.id
            WHERE r.expires_at > now() AND (NOT r.is_private OR %s)
            GROUP BY r.id ORDER BY r.created_at DESC LIMIT 50""", (request.state.admin,)).fetchall()

@app.post("/api/rooms")
def create(body: Create, request: Request):
    limit(request, "create", 3)
    human(body.captcha)
    code = secrets.token_urlsafe(9)
    hashed = pass_hash(body.passcode, code) if body.private and body.passcode else None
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
        if get_member(c, room, sid):
            return {"code": code}
        if c.execute("SELECT 1 FROM bans WHERE room_id=%s AND session_hash=%s", (room["id"], sha(sid))).fetchone():
            raise HTTPException(403, "You were removed from this room.")
        if room["passcode_hash"] and not hmac.compare_digest(room["passcode_hash"], pass_hash(body.passcode, code)):
            raise HTTPException(403, "Wrong passcode.")
        empty = not c.execute("SELECT 1 FROM members WHERE room_id=%s", (room["id"],)).fetchone()
        add_member(c, room, sid, body.nickname, "leader" if empty else "user")
    return {"code": code}

@app.get("/api/rooms/{code}")
def state(code: str, request: Request):
    admin = request.state.admin
    with db() as c:
        room = get_room(c, code)
        me = get_member(c, room, request.state.sid)
        if not me and not admin:
            raise HTTPException(403, "Join this room first.")
        members = c.execute("""SELECT slot,nickname,role,can_save,content,id::text AS id
            FROM members WHERE room_id=%s ORDER BY slot""", (room["id"],)).fetchall()
    return {"name": room["name"], "pinned": room["pinned_slot"], "expires": room["expires_at"],
            "me": me and me["slot"], "leader": bool(me and me["role"] == "leader"),
            "admin": admin, "members": members}

@app.post("/api/rooms/{code}/save")
def save(code: str, body: Save, request: Request):
    with db() as c:
        me = get_member(c, get_room(c, code), request.state.sid)
        if not me or not me["can_save"]:
            raise HTTPException(403, "Saving is turned off for you.")
        c.execute("UPDATE members SET content=%s, saved_at=now() WHERE id=%s", (body.content, me["id"]))
    return {}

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
        elif body.action in ("kick", "lock") and (admin or (me and me["role"] == "leader")):
            target = c.execute("SELECT * FROM members WHERE room_id=%s AND slot=%s", (rid, body.slot)).fetchone()
            if not target or (target["role"] == "leader" and not admin):
                raise HTTPException(403, "You can't do that to this coder.")
            if body.action == "lock":
                c.execute("UPDATE members SET can_save = NOT can_save WHERE id=%s", (target["id"],))
            else:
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
    if not hmac.compare_digest(body.password.encode(), ADMIN_PASSWORD.encode()):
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

app.include_router(make_router(db, get_room, get_member, limit))

if ON_VERCEL:   # fallback in case "/" is not served from public/
    @app.get("/")
    def home():
        return RedirectResponse("/index.html")
else:
    app.mount("/", StaticFiles(directory="public", html=True))
