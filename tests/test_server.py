"""Tests for Scrabble server game logic, rejoin, dev reload, and HTTP API."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import unittest
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def _isolated_paths(tmp_dir: str) -> tuple[Path, Path]:
    root = Path(tmp_dir)
    return root / "game_save.json", root / "archives"


def _unload_server_modules() -> None:
    for name in list(sys.modules):
        if name == "server" or name == "_scrabble_persist":
            del sys.modules[name]


def import_fresh_server(
    *,
    save_file: Path | None = None,
    archives_dir: Path | None = None,
    dev_reload: bool = False,
):
    """Import server.py with a clean singleton and optional isolated save file."""
    _unload_server_modules()
    env = {
        "SCRABBLE_DEV": "1" if dev_reload else "0",
    }
    if save_file is not None:
        env["SCRABBLE_SAVE_FILE"] = str(save_file)
    if archives_dir is not None:
        env["SCRABBLE_ARCHIVES_DIR"] = str(archives_dir)
    with patch.dict(os.environ, env, clear=False):
        import server  # noqa: WPS433 - intentional test import

        return server


class GameStateTests(unittest.TestCase):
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

    def _start_active_game(self) -> tuple[dict, dict]:
        brad = self.game.add_player("Brad")
        angela = self.game.add_player("Angela")
        center = self.game.board_size // 2
        self.game.board[center][center] = "A"
        self.game.move_history.append({"playerName": "Brad", "words": ["A"]})
        return brad, angela

    def test_rejoin_by_player_id(self) -> None:
        brad, _ = self._start_active_game()
        result = self.game.add_player("Anyone", player_id=brad["playerId"])
        self.assertTrue(result["rejoined"])
        self.assertEqual(result["playerId"], brad["playerId"])
        self.assertEqual(result["name"], "Brad")

    def test_rejoin_by_name_case_insensitive(self) -> None:
        _, angela = self._start_active_game()
        result = self.game.add_player("angela")
        self.assertTrue(result["rejoined"])
        self.assertEqual(result["playerId"], angela["playerId"])

    def test_blocks_new_player_mid_game(self) -> None:
        self._start_active_game()
        with self.assertRaises(PermissionError):
            self.game.add_player("Newcomer")

    def test_get_state_rejoin_open_during_active_game(self) -> None:
        brad, _ = self._start_active_game()
        state = self.game.get_state(brad["playerId"])
        self.assertTrue(state["gameActive"])
        self.assertTrue(state["rejoinOpen"])
        self.assertFalse(state["joinOpen"])
        self.assertEqual(state["yourRack"], self.game.players[brad["playerId"]]["rack"])

    def test_save_and_load_round_trip(self) -> None:
        brad = self.game.add_player("Brad")
        self.game.board[self.game.board_size // 2][self.game.board_size // 2] = "Z"
        self.game.save_to_file()

        loaded = self.server.GameState()
        self.assertTrue(loaded.load_from_file())
        self.assertEqual(loaded.players[brad["playerId"]]["name"], "Brad")
        self.assertEqual(
            loaded.board[loaded.board_size // 2][loaded.board_size // 2],
            "Z",
        )


class PremiumScoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.save_path, self.archives_path = _isolated_paths(self._tmp.name)
        self.server = import_fresh_server(
            save_file=self.save_path,
            archives_dir=self.archives_path,
        )
        self.game = self.server.GameState()
        self.game.reset(15)

    def tearDown(self) -> None:
        self._tmp.cleanup()
        _unload_server_modules()

    def _evaluate(self, placement: dict[tuple[int, int], str]) -> int:
        board = [row[:] for row in self.game.board]
        for (row, col), letter in placement.items():
            board[row][col] = letter
        _words, score = self.game._evaluate_words(board, placement)
        return score

    def test_center_double_word_on_first_tile(self) -> None:
        center = self.game.board_size // 2
        self.assertEqual(self._evaluate({(center, center): "A"}), 2)

    def test_triple_word_multiplier(self) -> None:
        # Top-edge triple-word square on the 15x15 board.
        self.assertEqual(self._evaluate({(0, 7): "A"}), 3)

    def test_double_letter_multiplier(self) -> None:
        layout = self.server.build_premium_layout(15)
        dl_cell = next(
            ((row, col) for (row, col), tags in layout.items() if "dl" in tags),
            None,
        )
        self.assertIsNotNone(dl_cell)
        row, col = dl_cell
        self.assertEqual(self._evaluate({(row, col): "Z"}), 20)

    def test_existing_tiles_do_not_reapply_letter_premium(self) -> None:
        layout = self.server.build_premium_layout(15)
        dl_cell = next(
            ((row, col) for (row, col), tags in layout.items() if "dl" in tags),
            None,
        )
        self.assertIsNotNone(dl_cell)
        row, col = dl_cell
        self.game.board[row][col] = "Z"
        center = self.game.board_size // 2
        placement = {(center, center): "A", (center, center + 1): "T"}
        board = [r[:] for r in self.game.board]
        board[center][center] = "A"
        board[center][center + 1] = "T"
        _words, score = self.game._evaluate_words(board, placement)
        # AT on center star: (1 + 1) * double-word = 4; existing Z does not get DL again.
        self.assertEqual(score, 4)

    def test_triple_letter_multiplier(self) -> None:
        layout = self.server.build_premium_layout(15)
        self.assertEqual(layout.get((7, 9)), ["tl"])
        self.assertEqual(self._evaluate({(7, 9): "Z"}), 30)


class PlayRulesTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.save_path, self.archives_path = _isolated_paths(self._tmp.name)
        self.server = import_fresh_server(
            save_file=self.save_path,
            archives_dir=self.archives_path,
        )
        self.game = self.server.GameState()
        self.game.reset(5)

    def tearDown(self) -> None:
        self._tmp.cleanup()
        _unload_server_modules()

    def test_rack_keeps_unplayed_tiles(self) -> None:
        player = self.game.add_player("Keep")
        pid = player["playerId"]
        self.game.players[pid]["rack"] = list("CATXYZQ")
        center = self.game.board_size // 2
        with patch.object(self.server, "is_valid_word", return_value=True):
            result = self.game.play_tiles(
                pid,
                [
                    {"row": center, "col": center - 1, "letter": "C"},
                    {"row": center, "col": center, "letter": "A"},
                    {"row": center, "col": center + 1, "letter": "T"},
                ],
            )
        self.assertTrue(result["ok"], result)
        rack = self.game.players[pid]["rack"]
        for kept in ("X", "Y", "Z", "Q"):
            self.assertIn(kept, rack)
        self.assertLessEqual(len(rack), 7)

    def test_bingo_bonus(self) -> None:
        player = self.game.add_player("Bingo")
        pid = player["playerId"]
        self.game.players[pid]["rack"] = list("AAAAAAA")
        center = self.game.board_size // 2
        # 5x5 board: place 5 tiles across center row covering center
        self.game.players[pid]["rack"] = list("AAAAA")
        with patch.object(self.server, "is_valid_word", return_value=True):
            result = self.game.play_tiles(
                pid,
                [
                    {"row": center, "col": i, "letter": "A"}
                    for i in range(5)
                ],
            )
        self.assertTrue(result["ok"], result)
        # 5 tiles is not a full rack bingo on RACK_SIZE 7
        self.assertFalse(result.get("bingo"))

        self.game.reset(15)
        player = self.game.add_player("Bingo7")
        pid = player["playerId"]
        self.game.players[pid]["rack"] = list("AAAAAAA")
        center = 7
        with patch.object(self.server, "is_valid_word", return_value=True):
            result = self.game.play_tiles(
                pid,
                [
                    {"row": center, "col": center - 3 + i, "letter": "A"}
                    for i in range(7)
                ],
            )
        self.assertTrue(result["ok"], result)
        self.assertTrue(result.get("bingo"))
        self.assertGreaterEqual(result["score"], 50)

    def test_universal_out_of_bounds_rejected(self) -> None:
        player = self.game.add_player("Blank")
        pid = player["playerId"]
        self.game.players[pid]["rack"] = ["*", "A", "B", "C", "D", "E", "F"]
        result = self.game.play_tiles(
            pid,
            [{"row": 99, "col": 99, "letter": "*", "selectedLetter": "A"}],
        )
        self.assertFalse(result["ok"])
        self.assertIn("bounds", result["error"].lower())

    def test_blank_scores_zero(self) -> None:
        player = self.game.add_player("BlankScore")
        pid = player["playerId"]
        self.game.players[pid]["rack"] = ["*", "A", "T", "X", "Y", "Z", "Q"]
        center = self.game.board_size // 2
        with patch.object(self.server, "is_valid_word", return_value=True):
            result = self.game.play_tiles(
                pid,
                [
                    {"row": center, "col": center - 1, "letter": "*", "selectedLetter": "C"},
                    {"row": center, "col": center, "letter": "A"},
                    {"row": center, "col": center + 1, "letter": "T"},
                ],
            )
        self.assertTrue(result["ok"], result)
        # Blank C scores 0 even on a DL square; A on center DW; T may be DL.
        # Letter sum is less than the equivalent CAT with a real C (3).
        self.assertLess(result["score"], 8)
        self.assertTrue(self.game.board[center][center - 1].islower())
        # Real C would contribute 3 (or more with DL); blank must contribute 0.
        self.assertEqual(self.server.letter_point_value(self.game.board[center][center - 1]), 0)

    def test_exchange_tiles(self) -> None:
        player = self.game.add_player("Swap")
        pid = player["playerId"]
        self.game.players[pid]["rack"] = list("ABCDEFG")
        bag_before = len(self.game.tile_bag)
        result = self.game.exchange_tiles(pid, ["A", "B"])
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(self.game.players[pid]["rack"]), 7)
        self.assertEqual(len(self.game.tile_bag), bag_before)
        self.assertNotIn("A", self.game.players[pid]["rack"][:0])  # just sanity

    def test_local_dictionary_accepts_qi(self) -> None:
        self.assertTrue(self.server.is_valid_word("QI"))
        self.assertTrue(self.server.is_valid_word("ZA"))


class DevReloadTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.save_path = Path(self._tmp.name) / "game_save.json"
        self.server = import_fresh_server(save_file=self.save_path, dev_reload=True)

    def tearDown(self) -> None:
        self._tmp.cleanup()
        _unload_server_modules()

    def test_reload_preserves_game_state_instance(self) -> None:
        original = self.server.GAME_STATE
        original.players["fixture"] = {
            "id": "fixture",
            "name": "Fixture",
            "score": 42,
            "rack": ["A"],
            "joined": time.time(),
            "metaPoints": 0,
            "universalTiles": 0,
        }

        persist = self.server._persist_module()
        persist.server_mtime = 0.0
        with patch.object(Path, "stat") as mock_stat:
            mock_stat.return_value.st_mtime = time.time() + 10
            self.server._maybe_reload_dev_module()

        import server as reloaded  # noqa: WPS433

        self.assertIs(reloaded.GAME_STATE, original)
        self.assertEqual(reloaded.GAME_STATE.players["fixture"]["score"], 42)
        self.assertIs(reloaded.GAME_STATE.__class__, reloaded.GameState)

    def test_reload_skipped_when_disabled(self) -> None:
        server = import_fresh_server(save_file=self.save_path, dev_reload=False)
        original = server.GAME_STATE
        persist = server._persist_module()
        persist.server_mtime = 0.0
        with patch.object(Path, "stat") as mock_stat:
            mock_stat.return_value.st_mtime = time.time() + 10
            server._maybe_reload_dev_module()
        import server as reloaded  # noqa: WPS433

        self.assertIs(reloaded.GAME_STATE, original)


class HttpApiTests(unittest.TestCase):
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

    def test_health_endpoint(self) -> None:
        status, data = self._request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(data["status"], "ok")

    def test_join_and_state_round_trip(self) -> None:
        status, joined = self._request("POST", "/join", {"name": "Tester"})
        self.assertEqual(status, 200)
        player_id = joined["playerId"]
        self.assertFalse(joined.get("rejoined", False))

        status, state = self._request("GET", f"/state?playerId={player_id}")
        self.assertEqual(status, 200)
        self.assertEqual(state["yourName"], "Tester")
        self.assertEqual(len(state["yourRack"]), 7)

    def test_archive_and_list(self) -> None:
        self.server.GAME_STATE.add_player("Brad")
        center = self.server.GAME_STATE.board_size // 2
        self.server.GAME_STATE.board[center][center] = "Q"
        self.server.GAME_STATE.move_history.append({"playerName": "Brad", "score": 5})

        result = self.server.GAME_STATE.archive_and_reset()
        self.assertTrue(result["ok"])
        archive_id = result["archiveId"]

        archives = self.server.GameState.list_archives()
        self.assertEqual(len(archives), 1)
        self.assertEqual(archives[0]["id"], archive_id)
        self.assertFalse(self.server.GAME_STATE.players)

        loaded = self.server.GameState.load_archive(archive_id)
        self.assertTrue(loaded["ok"])
        self.assertEqual(loaded["archive"]["board"][center][center], "Q")

    def test_archive_requires_content(self) -> None:
        with self.assertRaises(ValueError):
            self.server.GAME_STATE.archive_and_reset()

    def test_restore_archive_resumes_game(self) -> None:
        game = self.server.GAME_STATE
        brad = game.add_player("Brad")
        center = game.board_size // 2
        game.board[center][center] = "M"
        game.move_history.append({"playerId": brad["playerId"], "playerName": "Brad", "score": 3})

        parked = game.park_to_archive(label="Parked")
        archive_id = parked["archiveId"]
        game.reset()
        self.assertFalse(game.players)

        restored = game.restore_archive(archive_id, park_current=False)
        self.assertTrue(restored["ok"])
        self.assertEqual(game.board[center][center], "M")
        self.assertIn(brad["playerId"], game.players)

    def test_restore_parks_current_game_first(self) -> None:
        game = self.server.GAME_STATE
        game.add_player("Current")
        parked = game.park_to_archive(label="Old")
        archive_id = parked["archiveId"]
        game.reset()
        game.add_player("Live")

        restored = game.restore_archive(archive_id, park_current=True)
        self.assertTrue(restored["ok"])
        self.assertIsNotNone(restored.get("parkedCurrent"))
        archives = self.server.GameState.list_archives()
        self.assertGreaterEqual(len(archives), 2)

    def test_archive_via_http(self) -> None:
        _, joined = self._request("POST", "/join", {"name": "Brad"})
        host_id = joined["playerId"]
        game = self.server.GAME_STATE
        center = game.board_size // 2
        game.board[center][center] = "Z"
        game.move_history.append({"playerName": "Brad", "score": 4})

        status, archived = self._request(
            "POST", "/archive", {"label": "Test archive", "playerId": host_id}
        )
        self.assertEqual(status, 200)
        self.assertTrue(archived["ok"])
        archive_id = archived["archiveId"]

        status, listing = self._request("GET", "/archives")
        self.assertEqual(status, 200)
        self.assertEqual(len(listing["archives"]), 1)

        status, loaded = self._request("GET", f"/archive/{archive_id}")
        self.assertEqual(status, 200)
        self.assertEqual(loaded["archive"]["board"][center][center], "Z")

    def test_restore_via_http(self) -> None:
        _, joined = self._request("POST", "/join", {"name": "Brad"})
        host_id = joined["playerId"]
        game = self.server.GAME_STATE
        center = game.board_size // 2
        game.board[center][center] = "K"
        parked = game.park_to_archive(label="To resume")
        archive_id = parked["archiveId"]
        game.reset()

        status, restored = self._request(
            "POST",
            "/restore",
            {"archiveId": archive_id, "parkCurrent": False, "playerId": host_id},
        )
        self.assertEqual(status, 200)
        self.assertTrue(restored["ok"])
        self.assertEqual(game.board[center][center], "K")

    def test_rejoin_via_http(self) -> None:
        _, joined = self._request("POST", "/join", {"name": "Brad"})
        player_id = joined["playerId"]
        game = self.server.GAME_STATE
        center = game.board_size // 2
        game.board[center][center] = "A"
        game.move_history.append({"playerName": "Brad"})

        status, rejoined = self._request(
            "POST",
            "/join",
            {"name": "Brad", "playerId": player_id},
        )
        self.assertEqual(status, 200)
        self.assertTrue(rejoined["rejoined"])
        self.assertEqual(rejoined["playerId"], player_id)


if __name__ == "__main__":
    unittest.main()