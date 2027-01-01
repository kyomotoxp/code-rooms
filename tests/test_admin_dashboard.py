import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from uuid import uuid4

os.environ.setdefault("DATABASE_URL", "postgresql://test:test@localhost/test")
os.environ.setdefault("ADMIN_PASSWORD", "test-admin")
os.environ.setdefault("TURNSTILE_SITE_KEY", "test-site-key")
os.environ.setdefault("TURNSTILE_SECRET", "test-secret")

import main
from fastapi import HTTPException, Response


class Result:
    def __init__(self, rows=None):
        self.rows = rows or []
        self.rowcount = 0

    def fetchall(self):
        return self.rows

    def fetchone(self):
        return self.rows[0] if self.rows else None


class Connection:
    def __init__(self, rows=None, target=None, expiry=None, credential=None):
        self.rows = rows or []
        self.target = target
        self.expiry = expiry
        self.credential = credential
        self.statements = []

    def execute(self, query, params=()):
        self.statements.append((query, params))
        if query.startswith("SELECT r.code, r.name"):
            return Result(self.rows)
        if query.startswith("UPDATE rooms"):
            return Result([{"expires_at": self.expiry}])
        if query.startswith("SELECT password_hash,"):
            return Result([self.credential] if self.credential else [])
        if query.startswith("SELECT * FROM members WHERE room_id=%s AND id=%s"):
            return Result([self.target] if self.target else [])
        return Result()


class Database:
    def __init__(self, connection):
        self.connection = connection

    def __enter__(self):
        return self.connection

    def __exit__(self, *_):
        return False


def request(admin):
    return type("Request", (), {"state": type("State", (), {"sid": "admin-session", "admin": admin})()})()


class AdminDashboardTests(unittest.TestCase):
    def test_admin_room_list_requires_admin(self):
        with self.assertRaises(HTTPException) as error:
            main.admin_rooms(request(False))
        self.assertEqual(error.exception.status_code, 403)

    def test_admin_room_list_returns_visibility_expiry_and_members(self):
        expires = datetime.now(timezone.utc) + timedelta(hours=2)
        rows = [
            {"code": "public-room", "name": "Public", "is_private": False, "expires_at": expires,
             "member_id": str(uuid4()), "slot": 1, "nickname": "Ada", "role": "leader"},
            {"code": "private-room", "name": "Private", "is_private": True, "expires_at": expires,
             "member_id": None, "slot": None, "nickname": None, "role": None},
        ]
        connection = Connection(rows=rows)
        with patch.object(main, "db", return_value=Database(connection)), patch.object(main, "drop_idle"):
            rooms = main.admin_rooms(request(True))
        self.assertEqual([room["code"] for room in rooms], ["public-room", "private-room"])
        self.assertEqual(rooms[0]["member_count"], 1)
        self.assertEqual(rooms[0]["members"][0]["nickname"], "Ada")
        self.assertFalse(rooms[0]["is_private"])
        self.assertTrue(rooms[1]["is_private"])
        self.assertEqual(rooms[1]["member_count"], 0)

    def test_extend_room_adds_requested_minutes_to_current_expiry(self):
        expires = datetime.now(timezone.utc) + timedelta(hours=3)
        connection = Connection(expiry=expires)
        with patch.object(main, "db", return_value=Database(connection)), \
                patch.object(main, "get_room", return_value={"id": "room-id"}):
            result = main.extend_room("room-code", main.RoomExtension(minutes=60), request(True))
        self.assertEqual(result["expires_at"], expires)
        query, params = connection.statements[0]
        self.assertIn("expires_at=expires_at + make_interval", query)
        self.assertEqual(params, (60, "room-id"))

    def test_kick_removes_member_without_banning_and_ban_records_room_ban(self):
        member_id = uuid4()
        target = {"id": member_id, "role": "user", "session_hash": "member-hash"}
        for action in ("kick", "ban"):
            with self.subTest(action=action):
                connection = Connection(target=target)
                with patch.object(main, "db", return_value=Database(connection)), \
                        patch.object(main, "get_room", return_value={"id": "room-id"}), \
                        patch.object(main, "get_member", return_value=None):
                    main.action("room-code", main.Action(action=action, member_id=member_id), request(True))
                queries = [query for query, _ in connection.statements]
                self.assertTrue(any(query.startswith("DELETE FROM members") for query in queries))
                self.assertEqual(any(query.startswith("INSERT INTO bans") for query in queries), action == "ban")

    def test_non_admin_cannot_ban_from_room(self):
        with patch.object(main, "db", return_value=Database(Connection())), \
                patch.object(main, "get_room", return_value={"id": "room-id"}), \
                patch.object(main, "get_member", return_value={"id": "leader-id", "role": "leader"}):
            with self.assertRaises(HTTPException) as error:
                main.action("room-code", main.Action(action="ban", slot=2), request(False))
        self.assertEqual(error.exception.status_code, 403)

    def test_admin_login_authenticates_kyo_against_database_hash(self):
        connection = Connection(credential={"password_hash": "bcrypt-hash", "verified_hash": "bcrypt-hash"})
        response = Response()
        with patch.object(main, "db", return_value=Database(connection)), patch.object(main, "limit"):
            main.admin_login(main.Admin(username="Kyo", password="a-strong-password"), request(False), response)
        query, params = connection.statements[0]
        self.assertIn("crypt(encode(digest", query)
        self.assertIn("FROM admin_credentials", query)
        self.assertEqual(params, ("a-strong-password", "kyo"))
        self.assertIn("adm=", response.headers["set-cookie"])

    def test_admin_login_rejects_other_usernames_without_database_auth(self):
        connection = Connection()
        with patch.object(main, "db", return_value=Database(connection)), patch.object(main, "limit"):
            with self.assertRaises(HTTPException) as error:
                main.admin_login(main.Admin(username="not-kyo", password="a-strong-password"),
                                 request(False), Response())
        self.assertEqual(error.exception.status_code, 403)
        self.assertEqual(connection.statements, [])


if __name__ == "__main__":
    unittest.main()
