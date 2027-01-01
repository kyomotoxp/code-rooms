import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

os.environ.setdefault("DATABASE_URL", "postgresql://test:test@localhost/test")
os.environ.setdefault("ADMIN_PASSWORD", "test-admin")
os.environ.setdefault("TURNSTILE_SITE_KEY", "test-site-key")
os.environ.setdefault("TURNSTILE_SECRET", "test-secret")

import main
from fastapi import HTTPException


class Result:
    def __init__(self, rows=None):
        self.rows = rows or []

    def fetchall(self):
        return self.rows

    def fetchone(self):
        return self.rows[0] if self.rows else None


class Connection:
    def __init__(self, room, member, votes=None):
        self.room = room
        self.member = member
        self.votes = votes or {}
        self.statements = []

    def execute(self, query, params=()):
        self.statements.append((query, params))
        if query.startswith("SELECT * FROM rooms WHERE id=%s FOR UPDATE"):
            return Result([self.room])
        if query.startswith("SELECT slot,nickname,role,can_save,content,id::text AS id"):
            return Result([self.member] if self.member else [])
        if query.startswith("UPDATE rooms SET chaos_enabled=true"):
            level, options, next_at, room_id = params
            self.room.update(
                chaos_enabled=True,
                chaos_level=level,
                chaos_theme="chaos",
                chaos_options=options,
                chaos_next_at=next_at,
                chaos_event_at=None,
                chaos_activation=self.room["chaos_activation"] + 1,
            )
        elif query.startswith("UPDATE rooms SET chaos_enabled=false"):
            self.room.update(chaos_enabled=False, chaos_next_at=None, chaos_options=[])
        elif query.startswith("UPDATE rooms SET chaos_level="):
            level, next_at, _ = params
            self.room["chaos_level"] = level
            if self.room["chaos_enabled"] and self.room["chaos_next_at"] is not None:
                self.room["chaos_next_at"] = next_at
        elif query.startswith("INSERT INTO chaos_votes"):
            self.votes[params[1]] = params[2]
        elif query.startswith("SELECT theme, count(*) AS votes"):
            counts = {}
            for theme in self.votes.values():
                if theme in params[1]:
                    counts[theme] = counts.get(theme, 0) + 1
            return Result([{"theme": theme, "votes": count} for theme, count in counts.items()])
        elif query.startswith("UPDATE rooms SET chaos_theme=%s, chaos_options=ARRAY[]"):
            theme, room_id = params
            self.room.update(chaos_theme=theme, chaos_options=[], chaos_next_at=None)
        elif query.startswith("UPDATE rooms SET chaos_theme="):
            theme, options, next_at, event_at, room_id = params
            self.room.update(
                chaos_theme=theme,
                chaos_options=options,
                chaos_next_at=next_at,
                chaos_event_at=event_at,
            )
        elif query.startswith("DELETE FROM chaos_votes"):
            self.votes.clear()
        return Result()


class Database:
    def __init__(self, connection):
        self.connection = connection

    def __enter__(self):
        return self.connection

    def __exit__(self, *_):
        return False


def room_state(**overrides):
    room = {
        "id": "room-id",
        "chaos_enabled": False,
        "chaos_level": "mild",
        "chaos_theme": "neon",
        "chaos_options": [],
        "chaos_next_at": None,
        "chaos_event_at": None,
        "chaos_activation": 0,
    }
    room.update(overrides)
    return room


class ChaosTests(unittest.TestCase):
    def test_options_are_three_valid_palettes_and_exclude_current(self):
        options = main.chaos_options("chaos")
        self.assertEqual(len(options), 3)
        self.assertEqual(len(set(options)), 3)
        self.assertNotIn("chaos", options)
        self.assertTrue(set(options).issubset(main.CHAOS_THEMES))

    def test_room_leader_can_start_wild_mode(self):
        room = room_state()
        member = {"id": "leader-id", "role": "leader"}
        connection = Connection(room, member)
        request = type("Request", (), {"state": type("State", (), {"sid": "leader"})()})()
        with patch.object(main, "db", return_value=Database(connection)), \
                patch.object(main, "get_room", side_effect=lambda c, *_args, **_kwargs: c.room), \
                patch.object(main, "get_member", side_effect=lambda c, *_args: c.member):
            main.chaos_action("room", main.ChaosAction(action="start", level="wild"), request)
        self.assertTrue(room["chaos_enabled"])
        self.assertEqual(room["chaos_level"], "wild")
        self.assertEqual(room["chaos_theme"], "chaos")
        self.assertEqual(room["chaos_activation"], 1)
        self.assertEqual(len(room["chaos_options"]), 3)

    def test_non_leader_cannot_control_mode_but_can_vote(self):
        room = room_state(
            chaos_enabled=True,
            chaos_options=["petal", "amethyst", "chaos"],
            chaos_next_at=datetime.now(timezone.utc) + timedelta(minutes=1),
        )
        member = {"id": "member-id", "role": "user"}
        connection = Connection(room, member)
        request = type("Request", (), {"state": type("State", (), {"sid": "member"})()})()
        common = (
            patch.object(main, "db", return_value=Database(connection)),
            patch.object(main, "get_room", side_effect=lambda c, *_args, **_kwargs: c.room),
            patch.object(main, "get_member", side_effect=lambda c, *_args: c.member),
        )
        with common[0], common[1], common[2]:
            with self.assertRaises(HTTPException) as error:
                main.chaos_action("room", main.ChaosAction(action="stop"), request)
            self.assertEqual(error.exception.status_code, 403)
            main.chaos_action("room", main.ChaosAction(action="vote", theme="petal"), request)
            self.assertEqual(connection.votes["member-id"], "petal")

    def test_room_member_can_choose_shared_theme_during_chaos(self):
        for theme in ("aurora", "sunset", "mauve-glow", "luigi"):
            with self.subTest(theme=theme):
                room = room_state(
                    chaos_enabled=True,
                    chaos_options=["petal", "amethyst", "chaos"],
                    chaos_next_at=datetime.now(timezone.utc) + timedelta(minutes=1),
                )
                member = {"id": "member-id", "role": "user"}
                connection = Connection(room, member, {"member-id": "petal"})
                request = type("Request", (), {"state": type("State", (), {"sid": "member"})()})()
                with patch.object(main, "db", return_value=Database(connection)), \
                        patch.object(main, "get_room", side_effect=lambda c, *_args, **_kwargs: c.room), \
                        patch.object(main, "get_member", side_effect=lambda c, *_args: c.member):
                    main.chaos_action("room", main.ChaosAction(action="theme", theme=theme), request)
                self.assertEqual(room["chaos_theme"], theme)
                self.assertEqual(room["chaos_options"], [])
                self.assertIsNone(room["chaos_next_at"])
                self.assertFalse(connection.votes)

    def test_shared_theme_selection_requires_active_chaos(self):
        room = room_state()
        member = {"id": "member-id", "role": "user"}
        connection = Connection(room, member)
        request = type("Request", (), {"state": type("State", (), {"sid": "member"})()})()
        with patch.object(main, "db", return_value=Database(connection)), \
                patch.object(main, "get_room", side_effect=lambda c, *_args, **_kwargs: c.room), \
                patch.object(main, "get_member", side_effect=lambda c, *_args: c.member):
            with self.assertRaises(HTTPException) as error:
                main.chaos_action("room", main.ChaosAction(action="theme", theme="aurora"), request)
        self.assertEqual(error.exception.status_code, 409)

    def test_majority_vote_locks_winning_palette_and_resets_votes(self):
        room = room_state(
            chaos_enabled=True,
            chaos_level="mild",
            chaos_options=["petal", "amethyst", "chaos"],
            chaos_next_at=datetime.now(timezone.utc),
        )
        connection = Connection(room, None, {"member-1": "petal", "member-2": "petal", "member-3": "chaos"})
        main.advance_chaos(connection, room, datetime.now(timezone.utc))
        self.assertEqual(room["chaos_theme"], "petal")
        self.assertIsNone(room["chaos_next_at"])
        self.assertEqual(room["chaos_options"], [])
        self.assertFalse(connection.votes)

    def test_no_vote_round_keeps_roulette_running(self):
        now = datetime.now(timezone.utc)
        room = room_state(
            chaos_enabled=True,
            chaos_level="mild",
            chaos_options=["petal", "amethyst", "chaos"],
            chaos_next_at=now,
        )
        connection = Connection(room, None)
        with patch.object(main.secrets, "choice", return_value="amethyst"):
            main.advance_chaos(connection, room, now)
        self.assertEqual(room["chaos_theme"], "amethyst")
        self.assertGreater(room["chaos_next_at"], now)
        self.assertEqual(len(room["chaos_options"]), 3)

    def test_wild_room_event_advances_once_with_cooldown(self):
        room = room_state(
            chaos_enabled=True,
            chaos_level="wild",
            chaos_options=["petal"],
            chaos_next_at=datetime.now(timezone.utc),
        )
        connection = Connection(room, None)
        main.chaos_event(connection, room["id"])
        main.chaos_event(connection, room["id"])
        advances = [query for query, _ in connection.statements if query.startswith("UPDATE rooms SET chaos_theme=")]
        self.assertEqual(len(advances), 1)
        self.assertEqual(room["chaos_event_at"].tzinfo, timezone.utc)

    def test_wild_room_event_does_not_override_locked_vote(self):
        room = room_state(
            chaos_enabled=True,
            chaos_level="wild",
            chaos_theme="petal",
            chaos_options=[],
            chaos_next_at=None,
        )
        connection = Connection(room, None)
        main.chaos_event(connection, room["id"])
        advances = [query for query, _ in connection.statements if query.startswith("UPDATE rooms SET chaos_theme=")]
        self.assertEqual(advances, [])
        self.assertEqual(room["chaos_theme"], "petal")

    def test_locked_room_rejects_new_votes(self):
        room = room_state(
            chaos_enabled=True,
            chaos_theme="petal",
            chaos_options=[],
            chaos_next_at=None,
        )
        member = {"id": "member-id", "role": "user"}
        connection = Connection(room, member)
        request = type("Request", (), {"state": type("State", (), {"sid": "member"})()})()
        with patch.object(main, "db", return_value=Database(connection)), \
                patch.object(main, "get_room", side_effect=lambda c, *_args, **_kwargs: c.room), \
                patch.object(main, "get_member", side_effect=lambda c, *_args: c.member):
            with self.assertRaises(HTTPException) as error:
                main.chaos_action("room", main.ChaosAction(action="vote", theme="petal"), request)
        self.assertEqual(error.exception.status_code, 409)

    def test_changing_intensity_does_not_unlock_winning_palette(self):
        room = room_state(
            chaos_enabled=True,
            chaos_theme="petal",
            chaos_options=[],
            chaos_next_at=None,
        )
        member = {"id": "leader-id", "role": "leader"}
        connection = Connection(room, member)
        request = type("Request", (), {"state": type("State", (), {"sid": "leader"})()})()
        with patch.object(main, "db", return_value=Database(connection)), \
                patch.object(main, "get_room", side_effect=lambda c, *_args, **_kwargs: c.room), \
                patch.object(main, "get_member", side_effect=lambda c, *_args: c.member):
            main.chaos_action("room", main.ChaosAction(action="level", level="wild"), request)
        self.assertEqual(room["chaos_level"], "wild")
        self.assertIsNone(room["chaos_next_at"])

    def test_rooms_remain_joinable_before_chaos_migration(self):
        room = {
            "id": "room-id",
            "name": "Legacy room",
            "pinned_slot": None,
            "expires_at": datetime.now(timezone.utc),
        }
        member = {
            "id": "leader-id",
            "slot": 1,
            "nickname": "Tester",
            "role": "leader",
            "can_save": True,
            "content": "",
        }
        connection = Connection(room, member)
        request = type("Request", (), {"state": type("State", (), {"sid": "leader", "admin": False})()})()
        with patch.object(main, "db", return_value=Database(connection)), \
                patch.object(main, "get_room", side_effect=lambda c, *_args, **_kwargs: c.room), \
                patch.object(main, "get_member", side_effect=lambda c, *_args: c.member), \
                patch.object(main, "touch"), patch.object(main, "drop_idle"):
            main.chaos_event(connection, room["id"])
            state = main.state("room", request)
        self.assertFalse(state["chaos"]["available"])
        self.assertFalse(state["chaos"]["canControl"])


if __name__ == "__main__":
    unittest.main()
