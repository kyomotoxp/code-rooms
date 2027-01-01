import os
import unittest
from datetime import datetime, timedelta, timezone
from uuid import uuid4

os.environ.setdefault("DATABASE_URL", "postgresql://test:test@localhost/test")
os.environ.setdefault("ADMIN_PASSWORD", "test-admin")
os.environ.setdefault("TURNSTILE_SITE_KEY", "test-site-key")
os.environ.setdefault("TURNSTILE_SECRET", "test-secret")

import main


class Result:
    def __init__(self, rowcount=0, row=None):
        self.rowcount = rowcount
        self.row = row

    def fetchone(self):
        return self.row


class PresenceConnection:
    def __init__(self):
        self.visitor = None
        self.statements = []

    def execute(self, query, params=()):
        self.statements.append((query, params))
        if query.startswith("INSERT INTO admin_visitors"):
            if self.visitor:
                return Result()
            now = datetime.now(timezone.utc)
            self.visitor = {
                "id": str(uuid4()), "session_hash": params[1],
                "entered_at": now, "seen_at": now,
            }
            return Result(rowcount=1)
        if query.startswith("SELECT id::text AS id, seen_at"):
            stale = self.visitor["seen_at"] < datetime.now(timezone.utc) - timedelta(seconds=15)
            return Result(row={"id": self.visitor["id"], "stale": stale})
        if query.startswith("UPDATE admin_visitors SET entered_at"):
            now = datetime.now(timezone.utc)
            self.visitor["entered_at"] = now
            self.visitor["seen_at"] = now
        elif query.startswith("UPDATE admin_visitors SET seen_at"):
            self.visitor["seen_at"] = datetime.now(timezone.utc)
        return Result()


class AdminPresenceTests(unittest.TestCase):
    def test_heartbeat_does_not_create_a_new_entry_event(self):
        connection = PresenceConnection()
        room = {"id": "room-id"}
        visitor_id = main.touch_admin_presence(connection, room, "admin-session")
        first_entry = connection.visitor["entered_at"]
        self.assertEqual(main.touch_admin_presence(connection, room, "admin-session"), visitor_id)
        self.assertEqual(connection.visitor["entered_at"], first_entry)

    def test_stale_admin_presence_is_treated_as_a_new_entry(self):
        connection = PresenceConnection()
        room = {"id": "room-id"}
        main.touch_admin_presence(connection, room, "admin-session")
        connection.visitor["seen_at"] = datetime.now(timezone.utc) - timedelta(seconds=20)
        previous_entry = connection.visitor["entered_at"]
        main.touch_admin_presence(connection, room, "admin-session")
        self.assertGreater(connection.visitor["entered_at"], previous_entry)


if __name__ == "__main__":
    unittest.main()
