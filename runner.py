"""Shared Python code and latest output. The server only stores text; it never runs it."""
from fastapi import APIRouter, HTTPException, Request
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

STARTER = 'print("Hello from Code Rooms")\n'

class Edit(BaseModel):
    code: str = Field(max_length=20_000)
    version: int

class Result(BaseModel):
    status: str = Field(max_length=40)
    stdout: str = Field("", max_length=20_000)
    stderr: str = Field("", max_length=20_000)
    seconds: float = Field(ge=0, le=120)

def clean(s):
    return s.replace("\x00", "")   # Postgres cannot store NUL

def make_router(db, get_room, get_member, limit, on_run=None):
    router = APIRouter(prefix="/api/rooms/{room_code}/runner")

    def access(c, room_code, request, write=False, lock=False):
        room = get_room(c, room_code, lock=lock)   # same expiry and membership checks as the rest of the app
        me = get_member(c, room, request.state.sid)
        if not me and not request.state.admin:
            raise HTTPException(403, "Join this room first.")
        can_edit = bool(me and me["can_save"])
        if write and not can_edit:
            raise HTTPException(403, "You can't edit or run code here.")
        c.execute("INSERT INTO runner (room_id, code) VALUES (%s,%s) ON CONFLICT DO NOTHING", (room["id"], STARTER))
        return room["id"], me, can_edit

    @router.get("")
    def read(room_code: str, request: Request, v: int = -1, r: int = -1):
        with db() as c:
            rid, _, can_edit = access(c, room_code, request)
            row = c.execute("SELECT * FROM runner WHERE room_id=%s", (rid,)).fetchone()
        data = {"version": row["version"], "runId": row["run_id"], "by": row["ran_by"],
                "canEdit": can_edit, "starter": STARTER}
        if v != row["version"]:
            data["code"] = row["code"]
        if r != row["run_id"]:
            data["result"] = row["result"]
        return data

    @router.post("/code")
    def edit(room_code: str, body: Edit, request: Request):
        with db() as c:
            rid = access(c, room_code, request, write=True)[0]
            row = c.execute("UPDATE runner SET code=%s, version=version+1 WHERE room_id=%s AND version=%s RETURNING version",
                            (clean(body.code), rid, body.version)).fetchone()
        if not row:
            raise HTTPException(409, "Someone else changed the code.")
        return row

    @router.post("/result")
    def publish(room_code: str, body: Result, request: Request):
        limit(request, "result", 20)
        data = body.model_dump() | {"stdout": clean(body.stdout), "stderr": clean(body.stderr)}
        with db() as c:
            rid, me, _ = access(c, room_code, request, write=True, lock=bool(on_run))
            c.execute("UPDATE runner SET result=%s, ran_by=%s, run_id=run_id+1 WHERE room_id=%s",
                      (Jsonb(data), me["nickname"], rid))
            if on_run:
                on_run(c, rid)
        return {}

    return router
