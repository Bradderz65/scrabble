"""Tests that saved and parked games resume with full playable state."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path

from test_server import _isolated_paths, _unload_server_modules, import_fresh_server

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def _midgame_fixture(game) -> tuple[dict, dict, int]:
    """Return (brad, angela, center) after setting up an in-progress two-player game."""

    brad = game.add_player("Brad")
    angela = game.add_player("Angela")
    center = game.board_size // 2
    game.board[center][center] = "A"
    game.board[center][center + 1] = "B"
    game.players[brad["playerId"]]["score"] = 12
    game.players[angela["playerId"]]["score"] = 8
    game.players[brad["playerId"]]["rack"] = ["Q", "U", "I", "Z", "E", "R", "T"]
    game.players[angela["playerId"]]["rack"] = ["A", "N", "G", "L", "E", "S", "P"]
    game.tile_bag = ["X"] * 40
    game.current_turn_index = 1
    game.move_history = [
        {
            "playerId": brad["playerId"],
            "playerName": "Brad",
            "placements": [{"row": center, "col": center, "letter": "A"}],
            "words": [],
            "score": 12,
            "timestamp": 1.0,
        }
    ]
    game.last_move = game.move_history[-1]
    return brad, angela, center


class SavedGameResumeTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.save_path, self.archives_path = _isolated_paths(self._tmp.name)
        self.server = import_fresh_server(
            save_file=self.save_path,
            archives_dir=self.archives_path,
        )
        self.game = self.server.GameState()
        self.game.reset()

    def tearDown(self) -> None:
        self._tmp.cleanup()
        _unload_server_modules()

    def test_save_load_preserves_full_state(self) -> None:
        brad, angela, center = _midgame_fixture(self.game)
        self.game.save_to_file()

        loaded = self.server.GameState()
        self.assertTrue(loaded.load_from_file())

        self.assertEqual(loaded.board[center][center], "A")
        self.assertEqual(loaded.players[brad["playerId"]]["score"], 12)
        self.assertEqual(loaded.players[angela["playerId"]]["rack"], ["A", "N", "G", "L", "E", "S", "P"])
        self.assertEqual(loaded.turn_order, self.game.turn_order)
        self.assertEqual(loaded.current_turn_index, 1)
        self.assertEqual(len(loaded.tile_bag), 40)

        state = loaded.get_state(angela["playerId"])
        self.assertEqual(state["yourName"], "Angela")
        self.assertEqual(state["yourRack"], ["A", "N", "G", "L", "E", "S", "P"])
        self.assertEqual(state["currentPlayerId"], angela["playerId"])
        self.assertTrue(state["gameActive"])
        self.assertTrue(state["rejoinOpen"])

    def test_saved_game_survives_server_restart(self) -> None:
        brad, angela, center = _midgame_fixture(self.game)
        self.game.save_to_file()

        _unload_server_modules()
        restarted = import_fresh_server(
            save_file=self.save_path,
            archives_dir=self.archives_path,
        )

        state = restarted.GAME_STATE.get_state(brad["playerId"])
        self.assertEqual(state["yourName"], "Brad")
        self.assertEqual(len(state["yourRack"]), 7)
        self.assertEqual(restarted.GAME_STATE.board[center][center], "A")
        self.assertEqual(state["currentPlayerId"], angela["playerId"])

        rejoin = restarted.GAME_STATE.add_player("Brad", player_id=brad["playerId"])
        self.assertTrue(rejoin["rejoined"])

    def test_restore_archive_preserves_playable_state(self) -> None:
        brad, angela, center = _midgame_fixture(self.game)
        parked = self.game.park_to_archive(label="Weekend game")
        archive_id = parked["archiveId"]
        self.game.reset()

        restored = self.game.restore_archive(archive_id, park_current=False)
        self.assertTrue(restored["ok"])
        self.assertTrue(restored["gameActive"])

        self.assertEqual(self.game.board[center][center], "A")
        self.assertEqual(self.game.players[angela["playerId"]]["score"], 8)
        self.assertEqual(self.game.current_turn_index, 1)
        self.assertEqual(self.game.turn_order[1], angela["playerId"])

        angela_state = self.game.get_state(angela["playerId"])
        self.assertEqual(angela_state["yourRack"], ["A", "N", "G", "L", "E", "S", "P"])
        self.assertEqual(angela_state["currentPlayerId"], angela["playerId"])
        self.assertFalse(angela_state["joinOpen"])

    def test_restore_writes_save_and_survives_restart(self) -> None:
        brad, _, center = _midgame_fixture(self.game)
        archive_id = self.game.park_to_archive()["archiveId"]
        self.game.reset()
        self.game.restore_archive(archive_id, park_current=False)

        self.assertTrue(self.save_path.is_file())
        with open(self.save_path, encoding="utf-8") as fh:
            saved = json.load(fh)
        self.assertEqual(saved["board"][center][center], "A")
        self.assertIn(brad["playerId"], saved["players"])

        _unload_server_modules()
        restarted = import_fresh_server(
            save_file=self.save_path,
            archives_dir=self.archives_path,
        )
        state = restarted.GAME_STATE.get_state(brad["playerId"])
        self.assertEqual(state["yourName"], "Brad")
        self.assertTrue(state["gameActive"])

    def test_normalize_turn_order_after_load(self) -> None:
        brad, angela, _ = _midgame_fixture(self.game)
        snapshot = self.game.export_state_dict()
        snapshot["turn_order"] = [brad["playerId"], "ghost-player", angela["playerId"]]
        snapshot["current_turn_index"] = 2

        fresh = self.server.GameState()
        fresh.apply_state_dict(snapshot)

        self.assertEqual(fresh.turn_order, [brad["playerId"], angela["playerId"]])
        self.assertEqual(fresh.current_turn_index, 1)
        self.assertEqual(fresh.get_state(angela["playerId"])["currentPlayerId"], angela["playerId"])


class SavedGameResumeHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmp = tempfile.TemporaryDirectory()
        cls.save_path, cls.archives_path = _isolated_paths(cls._tmp.name)
        cls.server = import_fresh_server(
            save_file=cls.save_path,
            archives_dir=cls.archives_path,
            dev_reload=False,
        )
        cls.httpd = cls.server.ThreadingHTTPServer(
            ("127.0.0.1", 0),
            cls.server.ScrabbleRequestHandler,
        )
        cls.host, cls.port = cls.httpd.server_address
        cls._thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls._thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls._thread.join(timeout=2)
        cls._tmp.cleanup()
        _unload_server_modules()

    def setUp(self) -> None:
        self.server.GAME_STATE.reset()
        if self.archives_path.exists():
            for path in self.archives_path.glob("*.json"):
                path.unlink()

    def _request(self, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
        conn = HTTPConnection(self.host, self.port, timeout=5)
        payload = None
        headers = {}
        if body is not None:
            payload = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=payload, headers=headers)
        response = conn.getresponse()
        data = json.loads(response.read().decode("utf-8"))
        conn.close()
        return response.status, data

    def test_park_restore_rejoin_full_flow(self) -> None:
        game = self.server.GAME_STATE
        brad, angela, center = _midgame_fixture(game)
        brad_id = brad["playerId"]

        status, parked = self._request(
            "POST", "/archive", {"label": "Parked", "playerId": brad_id}
        )
        self.assertEqual(status, 200)
        archive_id = parked["archiveId"]

        status, restored = self._request(
            "POST",
            "/restore",
            {"archiveId": archive_id, "parkCurrent": False, "playerId": brad_id},
        )
        self.assertEqual(status, 200)
        self.assertTrue(restored["gameActive"])

        status, rejoined = self._request(
            "POST",
            "/join",
            {"name": "Angela", "playerId": angela["playerId"]},
        )
        self.assertEqual(status, 200)
        self.assertTrue(rejoined["rejoined"])

        status, state = self._request("GET", f"/state?playerId={angela['playerId']}")
        self.assertEqual(status, 200)
        self.assertEqual(state["yourName"], "Angela")
        self.assertEqual(len(state["yourRack"]), 7)
        self.assertEqual(state["board"][center][center], "A")
        self.assertEqual(state["currentPlayerId"], angela["playerId"])
        self.assertTrue(state["gameActive"])
        self.assertTrue(state["rejoinOpen"])

        status, brad_state = self._request("GET", f"/state?playerId={brad_id}")
        self.assertEqual(status, 200)
        self.assertEqual(brad_state["yourScore"], 12)

    def test_restore_then_server_restart(self) -> None:
        self._request("POST", "/join", {"name": "Brad"})
        game = self.server.GAME_STATE
        center = game.board_size // 2
        game.board[center][center] = "K"
        game.players[list(game.players.keys())[0]]["score"] = 15
        archive_id = game.park_to_archive()["archiveId"]
        game.reset()

        self._request("POST", "/restore", {"archiveId": archive_id, "parkCurrent": False})

        _unload_server_modules()
        restarted = import_fresh_server(
            save_file=self.save_path,
            archives_dir=self.archives_path,
            dev_reload=False,
        )

        player_id = list(restarted.GAME_STATE.players.keys())[0]
        state = restarted.GAME_STATE.get_state(player_id)
        self.assertEqual(state["yourScore"], 15)
        self.assertEqual(restarted.GAME_STATE.board[center][center], "K")
        self.assertTrue(state["gameActive"])


if __name__ == "__main__":
    unittest.main()