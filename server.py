#!/usr/bin/env python3
"""Scrabble game server providing REST endpoints and static assets."""

from __future__ import annotations

import importlib
import json
import os
import random
import re
import sys
import threading
import time
import types
import uuid
from collections import Counter
from functools import lru_cache
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import parse_qs, quote, urlparse

import socketserver
import socket
import urllib.error
import urllib.request

DEFAULT_BOARD_SIZE = 15

TILE_DISTRIBUTION = {
    "A": 9,
    "B": 2,
    "C": 2,
    "D": 4,
    "E": 12,
    "F": 2,
    "G": 3,
    "H": 2,
    "I": 9,
    "J": 1,
    "K": 1,
    "L": 4,
    "M": 2,
    "N": 6,
    "O": 8,
    "P": 2,
    "Q": 1,
    "R": 6,
    "S": 4,
    "T": 6,
    "U": 4,
    "V": 2,
    "W": 2,
    "X": 1,
    "Y": 2,
    "Z": 1,
}

LETTER_VALUES = {
    "A": 1,
    "B": 3,
    "C": 3,
    "D": 2,
    "E": 1,
    "F": 4,
    "G": 2,
    "H": 4,
    "I": 1,
    "J": 8,
    "K": 5,
    "L": 1,
    "M": 3,
    "N": 1,
    "O": 1,
    "P": 3,
    "Q": 10,
    "R": 1,
    "S": 1,
    "T": 1,
    "U": 1,
    "V": 4,
    "W": 4,
    "X": 8,
    "Y": 4,
    "Z": 10,
    "*": 0,  # Universal tile (wildcard) - worth 0 points but can be any letter
}

PROJECT_ROOT = Path(__file__).resolve().parent
STATIC_ROOT = PROJECT_ROOT / "static"
DATA_ROOT = PROJECT_ROOT / "data"
_save_override = os.environ.get("SCRABBLE_SAVE_FILE")
SAVE_FILE = Path(_save_override) if _save_override else PROJECT_ROOT / "game_save.json"
_archives_override = os.environ.get("SCRABBLE_ARCHIVES_DIR")
ARCHIVES_DIR = Path(_archives_override) if _archives_override else PROJECT_ROOT / "archives"
_ARCHIVE_ID_PATTERN = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$")
_PERSIST_MODULE_NAME = "_scrabble_persist"
RACK_SIZE = 7
BINGO_BONUS = 50
# Standard Scrabble: game ends after every player has passed twice in a row.
PASS_ROUNDS_TO_END = 2
MIN_BAG_FOR_EXCHANGE = 7

# Scrabble-common words often missing from system dictionaries.
SCRABBLE_EXTRA_WORDS = frozenset(
    {
        "AA", "AB", "AD", "AE", "AG", "AH", "AI", "AL", "AM", "AN", "AR", "AS", "AT",
        "AW", "AX", "AY", "BA", "BE", "BI", "BO", "BY", "DA", "DE", "DI", "DO", "ED",
        "EF", "EH", "EL", "EM", "EN", "ER", "ES", "ET", "EW", "EX", "FA", "FE", "GI",
        "GO", "HA", "HE", "HI", "HM", "HO", "ID", "IF", "IN", "IS", "IT", "JO", "KA",
        "KI", "LA", "LI", "LO", "MA", "ME", "MI", "MM", "MO", "MU", "MY", "NA", "NE",
        "NO", "NU", "OD", "OE", "OF", "OH", "OI", "OK", "OM", "ON", "OP", "OR", "OS",
        "OW", "OX", "OY", "PA", "PE", "PI", "PO", "QI", "RE", "SH", "SI", "SO", "TA",
        "TE", "TI", "TO", "UH", "UM", "UN", "UP", "US", "UT", "WE", "WO", "XI", "XU",
        "YA", "YE", "YO", "ZA", "QAT", "QIS", "ZAS", "XU", "CWM", "JIAO", "EUOI",
    }
)


def _validate_archive_id(archive_id: str) -> str:
    archive_id = archive_id.strip()
    if not _ARCHIVE_ID_PATTERN.fullmatch(archive_id):
        raise ValueError("Invalid archive id")
    return archive_id


def _archive_label_from_state(state_data: Dict[str, object]) -> str:
    players = state_data.get("players") or {}
    if not isinstance(players, dict) or not players:
        return "Archived game"
    ranked = sorted(
        players.values(),
        key=lambda pdata: (-int(pdata.get("score", 0)), str(pdata.get("name", ""))),
    )
    names = [str(pdata.get("name") or "Player") for pdata in ranked[:4]]
    if len(names) == 1:
        return names[0]
    if len(names) == 2:
        return f"{names[0]} vs {names[1]}"
    return ", ".join(names)


def _archive_summary(state_data: Dict[str, object], archive_id: str) -> Dict[str, object]:
    players = state_data.get("players") or {}
    player_rows: List[Dict[str, object]] = []
    if isinstance(players, dict):
        for pdata in players.values():
            player_rows.append(
                {
                    "name": pdata.get("name", "Player"),
                    "score": pdata.get("score", 0),
                }
            )
        player_rows.sort(key=lambda row: (-int(row["score"]), str(row["name"])))

    move_history = state_data.get("move_history") or []
    move_count = len(move_history) if isinstance(move_history, list) else 0
    archived_at = state_data.get("archived_at") or state_data.get("saved_at")

    return {
        "id": archive_id,
        "label": state_data.get("label") or _archive_label_from_state(state_data),
        "archivedAt": archived_at,
        "boardSize": state_data.get("board_size", DEFAULT_BOARD_SIZE),
        "moveCount": move_count,
        "players": player_rows,
    }


def _persist_module() -> types.ModuleType:
    module = sys.modules.get(_PERSIST_MODULE_NAME)
    if module is None:
        module = types.ModuleType(_PERSIST_MODULE_NAME)
        sys.modules[_PERSIST_MODULE_NAME] = module
    return module


def _dev_reload_enabled() -> bool:
    return os.environ.get("SCRABBLE_DEV", "1") != "0"


def _init_game_state() -> "GameState":
    persist = _persist_module()
    existing = getattr(persist, "GAME_STATE", None)
    if existing is not None:
        return existing

    game_state = GameState()
    if game_state.load_from_file():
        print("Resuming saved game")
    else:
        print("Starting new game")
    persist.GAME_STATE = game_state
    return game_state


def _sync_tracked_mtime() -> None:
    persist = _persist_module()
    try:
        persist.server_mtime = (PROJECT_ROOT / "server.py").stat().st_mtime
    except OSError:
        persist.server_mtime = 0.0


def _dev_server_module():
    """Return the reloadable server module (works for `python server.py` and `python -m server`)."""

    import importlib.util

    module_name = "server"
    server_path = PROJECT_ROOT / "server.py"

    module = sys.modules.get(module_name)
    if module is not None and getattr(module, "__file__", None):
        return module

    if __name__ == module_name:
        return sys.modules[module_name]

    spec = importlib.util.spec_from_file_location(module_name, server_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot load dev server module from {server_path}")

    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


def _maybe_reload_dev_module() -> None:
    if not _dev_reload_enabled():
        return

    persist = _persist_module()
    server_path = PROJECT_ROOT / "server.py"
    try:
        current_mtime = server_path.stat().st_mtime
    except OSError:
        return

    tracked_mtime = getattr(persist, "server_mtime", 0.0)
    if current_mtime <= tracked_mtime:
        return

    saved_state = getattr(persist, "GAME_STATE", None)
    try:
        module = _dev_server_module()
        importlib.reload(module)
    except Exception as exc:  # noqa: BLE001 - surface reload failures in dev
        print(f"[dev] Reload failed ({server_path.name}): {exc}")
        persist.server_mtime = current_mtime
        return

    persist.GAME_STATE = saved_state
    module.GAME_STATE = saved_state
    if saved_state is not None:
        saved_state.__class__ = module.GameState

    if __name__ == "__main__":
        main_module = sys.modules["__main__"]
        for attr in (
            "ScrabbleRequestHandler",
            "DevReloaderHandler",
            "GameState",
            "GAME_STATE",
            "_maybe_reload_dev_module",
            "_dev_server_module",
        ):
            if hasattr(module, attr):
                setattr(main_module, attr, getattr(module, attr))

    persist.server_mtime = current_mtime
    print(f"[dev] Reloaded {server_path.name} (game state preserved)")


class DictionaryLookupError(Exception):
    """Raised when the dictionary API cannot be reached."""


def discover_host_ips() -> List[str]:
    """Return a list of non-loopback IPv4 addresses for display."""

    addresses: set[str] = set()

    try:
        hostname = socket.gethostname()
        infos = socket.getaddrinfo(hostname, None, family=socket.AF_INET)
        for info in infos:
            ip = info[4][0]
            if ip.startswith("127."):
                continue
            addresses.add(ip)
    except socket.gaierror:
        pass

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("8.8.8.8", 80))
            ip = probe.getsockname()[0]
            if not ip.startswith("127."):
                addresses.add(ip)
    except OSError:
        pass

    if not addresses:
        addresses.add("127.0.0.1")

    return sorted(addresses)


_local_word_set: Optional[set[str]] = None
_local_words_lock = threading.Lock()


def _load_local_word_set() -> set[str]:
    """Load offline dictionary: extras + bundled files + system word lists.

    All available sources are merged. (Earlier builds stopped after the small
    bundled words.txt, which rejected valid words like ROME.)
    """
    words: set[str] = set(SCRABBLE_EXTRA_WORDS)
    words.update({"A", "I"})

    candidates = [
        DATA_ROOT / "words.txt",
        DATA_ROOT / "scrabble-words.txt",
        Path("/usr/share/dict/words"),
        Path("/usr/share/dict/linux.words"),
    ]
    for path in candidates:
        try:
            if not path.is_file():
                continue
            with path.open("r", encoding="utf-8", errors="ignore") as handle:
                for line in handle:
                    token = line.strip().upper()
                    if token.isalpha() and 2 <= len(token) <= 15:
                        words.add(token)
        except OSError:
            continue
    return words


def get_local_words() -> set[str]:
    global _local_word_set
    if _local_word_set is not None:
        return _local_word_set
    with _local_words_lock:
        if _local_word_set is None:
            _local_word_set = _load_local_word_set()
        return _local_word_set


def _online_dictionary_enabled() -> bool:
    return os.environ.get("SCRABBLE_ONLINE_DICT", "1").strip().lower() not in {
        "0",
        "false",
        "no",
        "off",
    }


def _lookup_word_online(word: str) -> bool:
    """Return True/False from the remote API; raise on transport failures."""
    url = f"https://api.dictionaryapi.dev/api/v2/entries/en/{quote(word.lower())}"
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "ScrabbleServer/1.0",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            status = getattr(response, "status", None) or response.getcode()
            if status == 404:
                return False
            if 200 <= status < 300:
                return True
            raise DictionaryLookupError(f"Unexpected dictionary response status {status}")
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return False
        raise DictionaryLookupError(f"Dictionary API HTTP error {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise DictionaryLookupError("Dictionary API unreachable") from exc


@lru_cache(maxsize=8192)
def is_valid_word(word: str) -> bool:
    """Validate a word via local dictionary first, then optional online API."""
    if not word:
        return False
    upper = word.upper()
    if upper in get_local_words():
        return True
    # Single-letter plays are only legal for A/I (already in local set).
    if len(upper) == 1:
        return False
    if not _online_dictionary_enabled():
        return False
    try:
        ok = _lookup_word_online(upper)
        # Remember online hits in the local set for offline/restarts this process.
        if ok:
            get_local_words().add(upper)
        return ok
    except DictionaryLookupError:
        # Offline / API failure: rely on local list only (do not block the game).
        return False


def letter_point_value(cell_letter: Optional[str]) -> int:
    """Point value for a board cell. Lowercase marks a blank/universal origin (0 pts)."""
    if not cell_letter:
        return 0
    if cell_letter == "*" or cell_letter.islower():
        return 0
    return LETTER_VALUES.get(cell_letter.upper(), 0)


def display_letter(cell_letter: Optional[str]) -> Optional[str]:
    if cell_letter is None:
        return None
    if cell_letter == "*":
        return "*"
    return cell_letter.upper()


def board_cell_is_blank(cell_letter: Optional[str]) -> bool:
    return bool(cell_letter) and cell_letter != "*" and cell_letter.islower()


def admin_token_ok(provided: Optional[str]) -> bool:
    expected = os.environ.get("SCRABBLE_ADMIN_TOKEN", "").strip()
    if not expected:
        return False
    return bool(provided) and provided.strip() == expected


def build_premium_layout(board_size: int) -> Dict[Tuple[int, int], List[str]]:
    """Mirror the premium square layout generated in static/app.js."""
    layout: Dict[Tuple[int, int], List[str]] = {}
    center = board_size // 2
    max_idx = board_size - 1

    def add(coords: List[Tuple[int, int]], class_name: str) -> None:
        for row, col in coords:
            if 0 <= row < board_size and 0 <= col < board_size:
                layout.setdefault((row, col), []).append(class_name)

    add(
        [
            (0, 0),
            (0, center),
            (0, max_idx),
            (center, 0),
            (center, max_idx),
            (max_idx, 0),
            (max_idx, center),
            (max_idx, max_idx),
        ],
        "tw",
    )

    dw_coords: List[Tuple[int, int]] = []
    num_dw = min(4, center // 2)
    for i in range(1, num_dw + 1):
        offset = int(i * (center / (num_dw + 1)))
        if 0 < offset < center:
            dw_coords.extend(
                [
                    (offset, offset),
                    (offset, max_idx - offset),
                    (max_idx - offset, offset),
                    (max_idx - offset, max_idx - offset),
                ]
            )
    dw_coords.append((center, center))
    add(dw_coords, "dw")

    tl_coords: List[Tuple[int, int]] = []
    quarter_point = board_size // 4
    three_quarter = board_size - 1 - quarter_point
    if board_size >= 9:
        for offset in range(1, 3):
            pos = int(board_size * (offset / 6))
            if 0 < pos < board_size - 1:
                tl_coords.extend(
                    [
                        (pos, center),
                        (max_idx - pos, center),
                        (center, pos),
                        (center, max_idx - pos),
                    ]
                )
        if 1 < quarter_point < max_idx - 1:
            tl_coords.extend(
                [
                    (quarter_point, quarter_point),
                    (quarter_point, three_quarter),
                    (three_quarter, quarter_point),
                    (three_quarter, three_quarter),
                ]
            )
    if tl_coords:
        add(tl_coords, "tl")

    dl_coords: List[Tuple[int, int]] = []
    dl_spacing = max(2, board_size // 5)
    for i in range(1, board_size - 1):
        for j in range(1, board_size - 1):
            if (i, j) not in layout:
                dl_coords.append((i, j))
    dl_offset = max(1, board_size // 6)
    if dl_offset < center:
        for coord in (
            (dl_offset, center),
            (max_idx - dl_offset, center),
            (center, dl_offset),
            (center, max_idx - dl_offset),
        ):
            if coord not in layout:
                dl_coords.append(coord)
    if dl_coords:
        limit = min(len(dl_coords), int(board_size * 1.5))
        add(dl_coords[:limit], "dl")

    add([(center, center)], "center")
    return layout


def effective_premium(tags: List[str]) -> Optional[str]:
    if "tw" in tags:
        return "tw"
    if "dw" in tags or "center" in tags:
        return "dw"
    if "tl" in tags:
        return "tl"
    if "dl" in tags:
        return "dl"
    return None


def score_word_positions(
    positions: List[Tuple[int, int]],
    board: List[List[Optional[str]]],
    placement_map: Dict[Tuple[int, int], str],
    premium_layout: Dict[Tuple[int, int], List[str]],
) -> int:
    """Score one word using letter/word multipliers on newly placed tiles only.

    Blank/universal tiles are stored lowercase on the board and always score 0
    letter points (premium word multipliers still apply).
    """
    word_sum = 0
    word_multiplier = 1
    for row, col in positions:
        letter = board[row][col]
        if not letter:
            continue
        letter_value = letter_point_value(letter)
        if (row, col) in placement_map:
            premium = effective_premium(premium_layout.get((row, col), []))
            if premium == "dl":
                letter_value *= 2
            elif premium == "tl":
                letter_value *= 3
            if premium == "dw":
                word_multiplier *= 2
            elif premium == "tw":
                word_multiplier *= 3
        word_sum += letter_value
    return word_sum * word_multiplier


def create_tile_bag() -> List[str]:
    bag: List[str] = []
    for letter, count in TILE_DISTRIBUTION.items():
        bag.extend([letter] * count)
    random.shuffle(bag)
    return bag


class GameState:
    """Mutable Scrabble game state with basic validation and scoring."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.board_size: int = DEFAULT_BOARD_SIZE
        self.board: List[List[Optional[str]]] = [
            [None for _ in range(self.board_size)] for _ in range(self.board_size)
        ]
        self.players: Dict[str, Dict[str, object]] = {}
        self.tile_bag: List[str] = create_tile_bag()
        self.move_history: List[Dict[str, object]] = []
        self.turn_order: List[str] = []
        self.current_turn_index: int = 0
        self.last_move: Optional[Dict[str, object]] = None
        self.last_word_positions: List[Dict[str, int]] = []
        self.auto_save: bool = True  # Enable auto-save by default
        self.host_player_id: Optional[str] = None
        self.consecutive_passes: int = 0
        self.game_over: bool = False
        self.game_over_reason: Optional[str] = None
        self.final_scores: Optional[Dict[str, object]] = None

    def _is_game_active(self) -> bool:
        if self.game_over:
            return True  # still "a game" until reset; join blocked via rejoin-only
        return any(cell is not None for row in self.board for cell in row) or bool(
            self.move_history
        )

    def _is_host(self, player_id: Optional[str], admin_token: Optional[str] = None) -> bool:
        if admin_token_ok(admin_token):
            return True
        if not self.players:
            return True
        if not player_id:
            return False
        if self.host_player_id and player_id == self.host_player_id:
            return True
        # Recover host if missing after older saves
        if not self.host_player_id and player_id in self.players:
            self.host_player_id = player_id
            return True
        return False

    def require_host(
        self, player_id: Optional[str], admin_token: Optional[str] = None
    ) -> Optional[str]:
        """Return an error message if the actor is not allowed to manage the game."""
        with self.lock:
            if self._is_host(player_id, admin_token):
                return None
            host_name = "the host"
            if self.host_player_id and self.host_player_id in self.players:
                host_name = str(self.players[self.host_player_id].get("name") or "the host")
            return f"Only {host_name} can do that."

    def set_board_size(self, size: int) -> None:
        """Set the board size for a new game."""
        with self.lock:
            if self._is_game_active() or self.players:
                raise PermissionError("Cannot change board size during an active game")
            if size < 5 or size > 25:
                raise ValueError("Board size must be between 5 and 25")
            self.board_size = size
            self.board = [[None for _ in range(self.board_size)] for _ in range(self.board_size)]
        self.save_to_file()

    def reset(self, board_size: Optional[int] = None) -> None:
        with self.lock:
            if board_size is not None:
                if board_size < 5 or board_size > 25:
                    raise ValueError("Board size must be between 5 and 25")
                self.board_size = board_size
            self.board = [[None for _ in range(self.board_size)] for _ in range(self.board_size)]
            self.players.clear()
            self.tile_bag = create_tile_bag()
            self.move_history.clear()
            self.turn_order = []
            self.current_turn_index = 0
            self.last_move = None
            self.last_word_positions = []
            self.host_player_id = None
            self.consecutive_passes = 0
            self.game_over = False
            self.game_over_reason = None
            self.final_scores = None
        self.clear_save_file()
        self.save_to_file()

    def _player_join_response(self, pdata: Dict[str, object], *, rejoined: bool) -> Dict[str, object]:
        return {
            "playerId": pdata["id"],
            "rack": list(pdata["rack"]),
            "name": pdata["name"],
            "score": pdata["score"],
            "rejoined": rejoined,
            "ok": True,
        }

    def add_player(self, name: str, player_id: Optional[str] = None) -> Dict[str, object]:
        name = name.strip() or "Player"
        normalized_name = name[:32]

        with self.lock:
            game_active = self._is_game_active()

            if player_id and player_id in self.players:
                return self._player_join_response(self.players[player_id], rejoined=True)

            for pdata in self.players.values():
                if pdata["name"].lower() == normalized_name.lower():
                    return self._player_join_response(pdata, rejoined=True)

            if game_active and self.players:
                raise PermissionError(
                    "Game in progress. Rejoin using your saved session or tap your name below."
                )

            player_id = uuid.uuid4().hex
            rack = self._draw_tiles(RACK_SIZE)
            self.players[player_id] = {
                "id": player_id,
                "name": normalized_name,
                "score": 0,
                "rack": rack,
                "joined": time.time(),
                "metaPoints": 0,
                "universalTiles": 0,
            }
            self.turn_order.append(player_id)
            if len(self.turn_order) == 1:
                self.current_turn_index = 0
            if not self.host_player_id:
                self.host_player_id = player_id

            result = self._player_join_response(self.players[player_id], rejoined=False)

        self.save_to_file()
        return result

    def get_state(self, player_id: Optional[str]) -> Dict[str, object]:
        with self.lock:
            # Expose uppercase letters + blank flags for the client.
            board_repr: List[List[Optional[Dict[str, object]]]] = []
            for row in self.board:
                board_row: List[Optional[Dict[str, object]]] = []
                for cell in row:
                    if cell is None:
                        board_row.append(None)
                    else:
                        board_row.append(
                            {
                                "letter": display_letter(cell),
                                "blank": board_cell_is_blank(cell),
                            }
                        )
                board_repr.append(board_row)

            # Backward-compatible simple letter grid for older clients / tests.
            board_letters = [
                [display_letter(cell) for cell in row] for row in self.board
            ]

            players = [
                {
                    "id": pdata["id"],
                    "name": pdata["name"],
                    "score": pdata["score"],
                    "rackCount": len(pdata["rack"]),
                }
                for pdata in self.players.values()
            ]
            players.sort(key=lambda p: (-p["score"], p["name"]))

            lobby_players: List[Dict[str, object]] = []
            for pid in self.turn_order:
                pdata = self.players.get(pid)
                if not pdata:
                    continue
                lobby_players.append(
                    {
                        "id": pdata["id"],
                        "name": pdata["name"],
                        "score": pdata["score"],
                    }
                )

            game_active = self._is_game_active()

            current_player_id = None
            if not self.game_over and self.turn_order:
                current_index = min(self.current_turn_index, len(self.turn_order) - 1)
                current_player_id = self.turn_order[current_index]
                if current_player_id not in self.players:
                    current_player_id = None

            rejoin_open = game_active and bool(self.players)
            can_exchange = (
                not self.game_over
                and len(self.tile_bag) >= MIN_BAG_FOR_EXCHANGE
            )

            response: Dict[str, object] = {
                "board": board_letters,
                "boardTiles": board_repr,
                "boardSize": self.board_size,
                "players": players,
                "tileBagCount": len(self.tile_bag),
                "recentMoves": self.move_history[-5:],
                "currentPlayerId": current_player_id,
                "currentPlayerName": self.players.get(current_player_id, {}).get("name")
                if current_player_id
                else None,
                "gameActive": game_active,
                "gameOver": self.game_over,
                "gameOverReason": self.game_over_reason,
                "finalScores": self.final_scores,
                "joinOpen": (not game_active or not self.players) and not self.game_over,
                "rejoinOpen": rejoin_open,
                "lobbyPlayers": lobby_players,
                "hostPlayerId": self.host_player_id,
                "consecutivePasses": self.consecutive_passes,
                "canExchange": can_exchange,
                "rackSize": RACK_SIZE,
            }

            # Add meta points info for all players
            if self.players:
                meta_points_info = {}
                for pid, pdata in self.players.items():
                    meta_points_info[pid] = {
                        "metaPoints": pdata.get("metaPoints", 0),
                        "universalTiles": pdata.get("universalTiles", 0),
                    }
                response["metaPointsInfo"] = meta_points_info

            if self.last_move:
                response["lastPlaced"] = self.last_move.get("placements", [])
                response["lastWordScore"] = self.last_move.get("score")
                response["lastMoveTimestamp"] = self.last_move.get("timestamp")
                response["lastWordPositions"] = self.last_word_positions
            else:
                response["lastPlaced"] = []
                response["lastWordScore"] = None
                response["lastMoveTimestamp"] = None
                response["lastWordPositions"] = []

            if player_id and player_id in self.players:
                pdata = self.players[player_id]
                response["yourRack"] = list(pdata["rack"])
                response["yourScore"] = pdata["score"]
                response["yourName"] = pdata["name"]
                response["yourMetaPoints"] = pdata.get("metaPoints", 0)
                response["yourUniversalTiles"] = pdata.get("universalTiles", 0)
                response["youAreHost"] = player_id == self.host_player_id
            return response

    def play_tiles(
        self, player_id: str, placements: List[Dict[str, int]]
    ) -> Dict[str, object]:
        if not placements:
            return {"ok": False, "error": "No tiles provided"}

        normalized = []
        for placement in placements:
            try:
                row = int(placement["row"])
                col = int(placement["col"])
                letter = str(placement["letter"]).upper()
                selected_letter = str(placement.get("selectedLetter", letter)).upper()
            except (KeyError, TypeError, ValueError):
                return {"ok": False, "error": "Invalid placement payload"}

            if letter not in LETTER_VALUES:
                return {"ok": False, "error": f"Unsupported tile '{letter}'"}

            if not (0 <= row < self.board_size and 0 <= col < self.board_size):
                return {"ok": False, "error": "Placement out of bounds"}

            if letter == "*":
                if selected_letter not in LETTER_VALUES or selected_letter == "*":
                    return {
                        "ok": False,
                        "error": "Universal tile must be assigned a valid letter",
                    }
                # Lowercase on board = blank origin (0 points).
                board_letter = selected_letter.lower()
                normalized.append((row, col, letter, board_letter))
            else:
                normalized.append((row, col, letter, letter))

        with self.lock:
            if self.game_over:
                return {"ok": False, "error": "Game is over"}

            if player_id not in self.players:
                return {"ok": False, "error": "Unknown player"}

            player = self.players[player_id]
            rack_counter = Counter(player["rack"])

            turn_error = self._ensure_player_turn_unlocked(player_id)
            if turn_error:
                return turn_error

            placement_map: Dict[Tuple[int, int], str] = {}
            tile_to_letter_map: Dict[Tuple[int, int], str] = {}
            for row, col, original_tile, board_letter in normalized:
                if (row, col) in placement_map:
                    return {"ok": False, "error": "Duplicate tile placement"}
                if self.board[row][col] is not None:
                    return {"ok": False, "error": "Board position already occupied"}
                if rack_counter[original_tile] <= 0:
                    return {"ok": False, "error": f"Tile '{original_tile}' not in rack"}
                rack_counter[original_tile] -= 1
                placement_map[(row, col)] = board_letter
                tile_to_letter_map[(row, col)] = original_tile

            if len(placement_map) > 1:
                rows = {row for row, _col in placement_map}
                cols = {col for _row, col in placement_map}
                if len(rows) != 1 and len(cols) != 1:
                    return {
                        "ok": False,
                        "error": "Tiles must align in a single row or column",
                    }

            board_empty = all(cell is None for row in self.board for cell in row)
            if board_empty:
                center_row, center_col = (self.board_size // 2, self.board_size // 2)
                if (center_row, center_col) not in placement_map:
                    return {
                        "ok": False,
                        "error": "First move must cover the center tile",
                    }

            touches_existing = any(
                self._touches_existing_tile(row, col) for row, col in placement_map
            )
            if not board_empty and not touches_existing:
                return {"ok": False, "error": "Move must connect to existing tiles"}

            if len(placement_map) > 1:
                if len({row for row, _ in placement_map}) == 1:
                    row = next(iter({row for row, _ in placement_map}))
                    columns = sorted(col for _row, col in placement_map)
                    for idx in range(columns[0], columns[-1] + 1):
                        if (row, idx) not in placement_map and self.board[row][idx] is None:
                            return {
                                "ok": False,
                                "error": "Placed tiles must form a continuous word",
                            }
                else:
                    col = next(iter({col for _, col in placement_map}))
                    rows_sorted = sorted(row for row, _col in placement_map)
                    for idx in range(rows_sorted[0], rows_sorted[-1] + 1):
                        if (idx, col) not in placement_map and self.board[idx][col] is None:
                            return {
                                "ok": False,
                                "error": "Placed tiles must form a continuous word",
                            }

            temp_board = [row[:] for row in self.board]
            for (row, col), letter in placement_map.items():
                temp_board[row][col] = letter

            words, score = self._evaluate_words(temp_board, placement_map)
            try:
                invalid_words = self._find_invalid_words(words)
            except DictionaryLookupError:
                return {
                    "ok": False,
                    "error": "Unable to verify words right now. Please try again shortly.",
                }
            if invalid_words:
                readable = ", ".join(sorted(set(invalid_words)))
                invalid_set = set(invalid_words)
                invalid_details: List[Dict[str, object]] = []
                seen_invalid: set[str] = set()
                for entry in words:
                    upper_word = str(entry.get("word", "")).upper()
                    if upper_word in invalid_set and upper_word not in seen_invalid:
                        seen_invalid.add(upper_word)
                        invalid_details.append(
                            {
                                "word": upper_word,
                                "positions": entry.get("positions", []),
                            }
                        )
                return {
                    "ok": False,
                    "error": f"Invalid word: {readable}",
                    "invalidWords": invalid_details,
                }
            if score == 0 and placement_map:
                premium_layout = build_premium_layout(self.board_size)
                score = sum(
                    score_word_positions(
                        [(row, col)], temp_board, placement_map, premium_layout
                    )
                    for row, col in placement_map
                )

            bingo = len(placement_map) == RACK_SIZE
            if bingo:
                score += BINGO_BONUS

            for (row, col), letter in placement_map.items():
                self.board[row][col] = letter
                original_tile = tile_to_letter_map[(row, col)]
                player["rack"].remove(original_tile)
                if original_tile == "*":
                    player["universalTiles"] = max(0, int(player.get("universalTiles", 0)) - 1)

            old_score = int(player["score"])
            player["score"] = old_score + score

            # Meta points: 1 per 8 points scored this turn (including bingo).
            meta_points_earned = score // 8
            old_meta_points = int(player.get("metaPoints", 0))
            new_meta_points = old_meta_points + meta_points_earned
            player["metaPoints"] = new_meta_points

            will_award_universal = self._should_award_universal(
                player, old_meta_points, new_meta_points
            )
            # Keep unplayed tiles; only draw enough to refill (leave room for a new *).
            self._refill_rack_after_play(
                player, reserve_for_universal=will_award_universal
            )
            if will_award_universal:
                player["rack"].append("*")
                player["universalTiles"] = 1

            self.consecutive_passes = 0

            move_record = {
                "playerId": player_id,
                "playerName": player["name"],
                "placements": [
                    {
                        "row": row,
                        "col": col,
                        "letter": display_letter(letter),
                        "blank": board_cell_is_blank(letter),
                    }
                    for (row, col), letter in placement_map.items()
                ],
                "words": words,
                "score": score,
                "bingo": bingo,
                "timestamp": time.time(),
            }
            self.move_history.append(move_record)
            self.last_move = move_record
            self.last_word_positions = self._select_primary_word_positions(
                words, placement_map
            )

            went_out = not player["rack"] and not self.tile_bag
            if went_out:
                self._finalize_game_unlocked(
                    reason="rack_empty",
                    went_out_player_id=player_id,
                )
            else:
                self._advance_turn()

            result = {
                "ok": True,
                "score": score,
                "bingo": bingo,
                "totalScore": player["score"],
                "rack": list(player["rack"]),
                "words": words,
                "tileBagCount": len(self.tile_bag),
                "gameOver": self.game_over,
                "gameOverReason": self.game_over_reason,
                "finalScores": self.final_scores,
            }

        self.save_to_file()
        return result

    def _ensure_player_turn_unlocked(self, player_id: str) -> Optional[Dict[str, object]]:
        if not self.turn_order:
            return None
        self.turn_order = [pid for pid in self.turn_order if pid in self.players]
        if not self.turn_order:
            self.turn_order.append(player_id)
            self.current_turn_index = 0
        self.current_turn_index %= len(self.turn_order)
        expected_player_id = self.turn_order[self.current_turn_index]
        if player_id != expected_player_id:
            current_name = self.players.get(expected_player_id, {}).get(
                "name", "another player"
            )
            return {"ok": False, "error": f"It's {current_name}'s turn."}
        return None

    def _refill_rack_after_play(
        self, player: Dict[str, object], *, reserve_for_universal: bool = False
    ) -> None:
        """Keep remaining tiles and draw only enough to reach RACK_SIZE."""
        rack: List[str] = list(player.get("rack") or [])
        existing_star = "*" if "*" in rack else None
        letters = [t for t in rack if t != "*"]
        reserved = 1 if (reserve_for_universal and not existing_star) else 0
        capacity = RACK_SIZE - reserved

        kept: List[str] = letters[:capacity]
        if existing_star and len(kept) < RACK_SIZE:
            kept.append("*")
        needed = capacity - len(kept)
        if needed > 0:
            kept.extend(self._draw_tiles(min(needed, len(self.tile_bag))))
        player["rack"] = kept[:RACK_SIZE]
        player["universalTiles"] = 1 if "*" in player["rack"] else 0

    def _should_award_universal(
        self,
        player: Dict[str, object],
        old_meta_points: int,
        new_meta_points: int,
    ) -> bool:
        if "*" in (player.get("rack") or []):
            return False
        if int(player.get("universalTiles", 0)) > 0:
            return False
        return (new_meta_points // 2) - (old_meta_points // 2) > 0

    def exchange_tiles(
        self, player_id: str, tiles: List[str]
    ) -> Dict[str, object]:
        """Exchange rack tiles for new ones (requires ≥7 tiles in the bag)."""
        if not tiles:
            return {"ok": False, "error": "Select at least one tile to exchange"}

        normalized: List[str] = []
        for tile in tiles:
            letter = str(tile).upper()
            if letter not in LETTER_VALUES:
                return {"ok": False, "error": f"Unsupported tile '{tile}'"}
            normalized.append(letter)

        with self.lock:
            if self.game_over:
                return {"ok": False, "error": "Game is over"}
            if player_id not in self.players:
                return {"ok": False, "error": "Unknown player"}
            if len(self.tile_bag) < MIN_BAG_FOR_EXCHANGE:
                return {
                    "ok": False,
                    "error": f"Need at least {MIN_BAG_FOR_EXCHANGE} tiles in the bag to exchange",
                }

            turn_error = self._ensure_player_turn_unlocked(player_id)
            if turn_error:
                return turn_error

            player = self.players[player_id]
            rack_counter = Counter(player["rack"])
            exchange_counter = Counter(normalized)
            for letter, count in exchange_counter.items():
                if rack_counter[letter] < count:
                    return {"ok": False, "error": f"Tile '{letter}' not in rack"}

            # Remove exchanged tiles from rack.
            rack = list(player["rack"])
            for letter in normalized:
                rack.remove(letter)

            # Draw replacements first, then return exchanged tiles (standard rule).
            drawn = self._draw_tiles(len(normalized))
            if len(drawn) < len(normalized):
                # Put back what we drew and abort (shouldn't happen given bag check).
                self.tile_bag.extend(drawn)
                return {"ok": False, "error": "Not enough tiles in the bag"}

            self.tile_bag.extend(normalized)
            random.shuffle(self.tile_bag)
            rack.extend(drawn)
            player["rack"] = rack
            if "*" not in player["rack"]:
                player["universalTiles"] = 0

            self.consecutive_passes = 0
            pass_record = {
                "playerId": player_id,
                "playerName": player["name"],
                "placements": [],
                "words": [],
                "score": 0,
                "timestamp": time.time(),
                "exchange": True,
                "exchangeCount": len(normalized),
            }
            self.move_history.append(pass_record)
            self.last_move = pass_record
            self.last_word_positions = []
            self._advance_turn()

            result = {
                "ok": True,
                "message": f"Exchanged {len(normalized)} tile(s).",
                "rack": list(player["rack"]),
                "tileBagCount": len(self.tile_bag),
            }

        self.save_to_file()
        return result

    def _finalize_game_unlocked(
        self,
        reason: str,
        went_out_player_id: Optional[str] = None,
    ) -> None:
        """Apply end-game leftover penalties/bonuses and mark the game finished."""
        if self.game_over:
            return

        leftover_values: Dict[str, int] = {}
        for pid, pdata in self.players.items():
            total = sum(LETTER_VALUES.get(str(t).upper(), 0) for t in pdata.get("rack") or [])
            leftover_values[pid] = total

        adjustments: Dict[str, int] = {pid: 0 for pid in self.players}
        if went_out_player_id and went_out_player_id in self.players:
            bonus = sum(
                value
                for pid, value in leftover_values.items()
                if pid != went_out_player_id
            )
            adjustments[went_out_player_id] = bonus
            for pid, value in leftover_values.items():
                if pid != went_out_player_id:
                    adjustments[pid] = -value
        else:
            for pid, value in leftover_values.items():
                adjustments[pid] = -value

        standings = []
        for pid, pdata in self.players.items():
            before = int(pdata.get("score", 0))
            after = before + adjustments.get(pid, 0)
            pdata["score"] = after
            standings.append(
                {
                    "playerId": pid,
                    "name": pdata.get("name"),
                    "score": after,
                    "adjustment": adjustments.get(pid, 0),
                    "leftoverValue": leftover_values.get(pid, 0),
                    "rack": list(pdata.get("rack") or []),
                }
            )
        standings.sort(key=lambda row: (-int(row["score"]), str(row["name"])))

        self.game_over = True
        self.game_over_reason = reason
        self.final_scores = {
            "standings": standings,
            "wentOutPlayerId": went_out_player_id,
            "reason": reason,
        }
        self.last_move = {
            "playerId": went_out_player_id,
            "playerName": self.players.get(went_out_player_id, {}).get("name")
            if went_out_player_id
            else None,
            "placements": [],
            "words": [],
            "score": 0,
            "timestamp": time.time(),
            "gameOver": True,
            "reason": reason,
        }
        self.move_history.append(self.last_move)

    def _touches_existing_tile(self, row: int, col: int) -> bool:
        for d_row, d_col in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            n_row, n_col = row + d_row, col + d_col
            if 0 <= n_row < self.board_size and 0 <= n_col < self.board_size:
                if self.board[n_row][n_col] is not None:
                    return True
        return False

    def _evaluate_words(
        self, board: List[List[Optional[str]]], placement_map: Dict[Tuple[int, int], str]
    ) -> Tuple[List[Dict[str, object]], int]:
        """Evaluate words formed by placements, applying premium square multipliers."""
        seen: set[Tuple[Tuple[int, int], ...]] = set()
        words: List[Dict[str, object]] = []
        total_points = 0
        premium_layout = build_premium_layout(self.board_size)

        for row, col in placement_map:
            for delta in ((0, 1), (1, 0)):
                positions = self._collect_word_positions(board, row, col, delta)
                if not positions:
                    continue
                key = tuple(positions)
                if key in seen:
                    continue
                seen.add(key)
                letters = [board[r][c] for r, c in positions if board[r][c]]
                if not letters:
                    continue
                if len(letters) == 1 and len(placement_map) > 1:
                    continue

                word = "".join(display_letter(ch) or "" for ch in letters)
                word_score = score_word_positions(
                    positions, board, placement_map, premium_layout
                )

                words.append(
                    {
                        "word": word,
                        "positions": [
                            {"row": r, "col": c} for r, c in positions
                        ],
                        "points": word_score,
                    }
                )
                total_points += word_score

        return words, total_points

    def _find_invalid_words(self, words: List[Dict[str, object]]) -> List[str]:
        invalid: List[str] = []
        seen: set[str] = set()
        for entry in words:
            word = entry.get("word")
            if not word:
                continue
            upper_word = str(word).upper()
            if upper_word in seen:
                continue
            seen.add(upper_word)
            if len(upper_word) == 1:
                # Single-letter words rely on the dictionary; 'A' and 'I' are allowed.
                pass
            try:
                if not is_valid_word(upper_word):
                    invalid.append(upper_word)
            except DictionaryLookupError:
                raise
        return invalid

    def _collect_word_positions(
        self,
        board: List[List[Optional[str]]],
        start_row: int,
        start_col: int,
        delta: Tuple[int, int],
    ) -> List[Tuple[int, int]]:
        d_row, d_col = delta
        row, col = start_row, start_col

        while self._in_bounds(row - d_row, col - d_col) and board[row - d_row][col - d_col]:
            row -= d_row
            col -= d_col

        positions: List[Tuple[int, int]] = []
        cur_row, cur_col = row, col
        while self._in_bounds(cur_row, cur_col) and board[cur_row][cur_col]:
            positions.append((cur_row, cur_col))
            cur_row += d_row
            cur_col += d_col
        return positions

    def _in_bounds(self, row: int, col: int) -> bool:
        return 0 <= row < self.board_size and 0 <= col < self.board_size

    def _draw_tiles(self, count: int) -> List[str]:
        drawn: List[str] = []
        for _ in range(count):
            if not self.tile_bag:
                break
            drawn.append(self.tile_bag.pop())
        return drawn

    def _select_primary_word_positions(
        self,
        words: List[Dict[str, object]],
        placement_map: Dict[Tuple[int, int], str],
    ) -> List[Dict[str, int]]:
        if not words:
            return []

        placement_keys = {f"{row}:{col}" for (row, col) in placement_map}

        for entry in words:
            positions = entry.get("positions")
            if not positions:
                continue
            pos_keys = {f"{p['row']}:{p['col']}" for p in positions}
            if placement_keys and placement_keys.issubset(pos_keys):
                return [
                    {"row": int(p["row"]), "col": int(p["col"]) }
                    for p in positions
                ]

        longest = max(words, key=lambda w: len(w.get("positions") or []))
        return [
            {"row": int(p["row"]), "col": int(p["col"])}
            for p in longest.get("positions") or []
        ]

    def pass_turn(self, player_id: str) -> Dict[str, object]:
        """Pass the turn to the next player."""
        with self.lock:
            if self.game_over:
                return {"ok": False, "error": "Game is over"}
            if player_id not in self.players:
                return {"ok": False, "error": "Unknown player"}

            turn_error = self._ensure_player_turn_unlocked(player_id)
            if turn_error:
                return turn_error

            player = self.players[player_id]
            pass_record = {
                "playerId": player_id,
                "playerName": player["name"],
                "placements": [],
                "words": [],
                "score": 0,
                "timestamp": time.time(),
                "pass": True,
            }
            self.move_history.append(pass_record)
            self.last_move = pass_record
            self.last_word_positions = []

            self.consecutive_passes += 1
            pass_limit = max(1, len(self.players)) * PASS_ROUNDS_TO_END
            if self.players and self.consecutive_passes >= pass_limit:
                self._finalize_game_unlocked(reason="consecutive_passes")
                result = {
                    "ok": True,
                    "message": "Turn passed — game over after consecutive passes.",
                    "gameOver": True,
                    "gameOverReason": self.game_over_reason,
                    "finalScores": self.final_scores,
                    "nextPlayerName": None,
                }
            else:
                self._advance_turn()
                next_name = None
                if self.turn_order:
                    next_id = self.turn_order[self.current_turn_index]
                    next_name = self.players.get(next_id, {}).get("name", "Unknown")
                result = {
                    "ok": True,
                    "message": "Turn passed successfully",
                    "nextPlayerName": next_name,
                    "gameOver": False,
                }

        self.save_to_file()
        return result

    def _advance_turn(self) -> None:
        if not self.turn_order:
            return

        # Remove any players that might have disappeared from the roster
        self.turn_order = [pid for pid in self.turn_order if pid in self.players]
        if not self.turn_order:
            self.current_turn_index = 0
            return

        self.current_turn_index %= len(self.turn_order)
        self.current_turn_index = (self.current_turn_index + 1) % len(self.turn_order)

    def _snapshot_state_unlocked(self) -> Dict[str, object]:
        return {
            "board_size": self.board_size,
            "board": [[cell for cell in row] for row in self.board],
            "players": {
                pid: {
                    **pdata,
                    "rack": list(pdata.get("rack", [])),
                }
                for pid, pdata in self.players.items()
            },
            "tile_bag": list(self.tile_bag),
            "move_history": list(self.move_history),
            "turn_order": list(self.turn_order),
            "current_turn_index": self.current_turn_index,
            "last_move": self.last_move,
            "last_word_positions": list(self.last_word_positions),
            "host_player_id": self.host_player_id,
            "consecutive_passes": self.consecutive_passes,
            "game_over": self.game_over,
            "game_over_reason": self.game_over_reason,
            "final_scores": self.final_scores,
            "saved_at": time.time(),
        }

    def export_state_dict(self) -> Dict[str, object]:
        with self.lock:
            return self._snapshot_state_unlocked()

    def _normalize_loaded_state(self) -> None:
        """Repair turn order after loading saved or parked games."""

        current_player_id = None
        if self.turn_order and 0 <= self.current_turn_index < len(self.turn_order):
            current_player_id = self.turn_order[self.current_turn_index]

        self.turn_order = [pid for pid in self.turn_order if pid in self.players]
        if not self.turn_order and self.players:
            self.turn_order = list(self.players.keys())

        if not self.turn_order:
            self.current_turn_index = 0
        elif current_player_id and current_player_id in self.turn_order:
            self.current_turn_index = self.turn_order.index(current_player_id)
        else:
            self.current_turn_index %= len(self.turn_order)

    def apply_state_dict(self, state_data: Dict[str, object]) -> None:
        with self.lock:
            self.board_size = int(state_data.get("board_size", DEFAULT_BOARD_SIZE))
            self.board = state_data.get(
                "board",
                [[None for _ in range(self.board_size)] for _ in range(self.board_size)],
            )
            self.players = state_data.get("players", {})
            self.tile_bag = state_data.get("tile_bag", create_tile_bag())
            self.move_history = state_data.get("move_history", [])
            self.turn_order = state_data.get("turn_order", [])
            self.current_turn_index = int(state_data.get("current_turn_index", 0))
            self.last_move = state_data.get("last_move")
            self.last_word_positions = state_data.get("last_word_positions", [])
            self.host_player_id = state_data.get("host_player_id")
            self.consecutive_passes = int(state_data.get("consecutive_passes", 0) or 0)
            self.game_over = bool(state_data.get("game_over", False))
            self.game_over_reason = state_data.get("game_over_reason")
            self.final_scores = state_data.get("final_scores")
            if not self.host_player_id and self.turn_order:
                self.host_player_id = self.turn_order[0]
            elif not self.host_player_id and self.players:
                self.host_player_id = next(iter(self.players.keys()))
            # Repair rack overflow / universal counters from older builds.
            for pdata in self.players.values():
                rack = list(pdata.get("rack") or [])
                stars = [t for t in rack if t == "*"][:1]
                letters = [t for t in rack if t != "*"]
                if stars:
                    # Prefer keeping the universal tile within the 7-slot rack.
                    fixed = (letters[: RACK_SIZE - 1] + stars)[:RACK_SIZE]
                else:
                    fixed = letters[:RACK_SIZE]
                pdata["rack"] = fixed
                pdata["universalTiles"] = 1 if "*" in fixed else int(
                    pdata.get("universalTiles", 0) or 0
                )
                if pdata["universalTiles"] and "*" not in fixed and len(fixed) < RACK_SIZE:
                    fixed.append("*")
                    pdata["rack"] = fixed
                    pdata["universalTiles"] = 1
                elif "*" not in fixed:
                    pdata["universalTiles"] = 0
            self._normalize_loaded_state()

    def _has_archivable_content(self) -> bool:
        return bool(self.players or self.move_history or self._is_game_active())

    def save_to_file(self) -> None:
        """Save the current game state to a file."""
        if not self.auto_save:
            return

        state_data = self.export_state_dict()
        try:
            with open(SAVE_FILE, "w", encoding="utf-8") as f:
                json.dump(state_data, f, indent=2)
        except Exception as exc:
            print(f"Warning: Failed to save game state: {exc}")

    def load_from_file(self) -> bool:
        """Load game state from a file. Returns True if successful."""
        if not SAVE_FILE.exists():
            return False

        try:
            with open(SAVE_FILE, "r", encoding="utf-8") as f:
                state_data = json.load(f)

            self.apply_state_dict(state_data)

            saved_at = state_data.get("saved_at")
            if saved_at:
                saved_time = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(saved_at))
                print(f"Loaded saved game from {saved_time}")
            else:
                print("Loaded saved game")

            return True
        except Exception as exc:
            print(f"Warning: Failed to load game state: {exc}")
            return False

    def park_to_archive(self, label: Optional[str] = None) -> Dict[str, object]:
        """Save the current game to archives without clearing the active slot."""

        with self.lock:
            if not self._has_archivable_content():
                raise ValueError("Nothing to save yet. Play a game or add players first.")
            snapshot = self._snapshot_state_unlocked()

        snapshot["archived_at"] = time.time()
        snapshot["label"] = (label or "").strip() or _archive_label_from_state(snapshot)

        archive_id = f"{int(snapshot['archived_at'])}_{uuid.uuid4().hex[:8]}"
        ARCHIVES_DIR.mkdir(parents=True, exist_ok=True)
        archive_path = ARCHIVES_DIR / f"{archive_id}.json"
        with open(archive_path, "w", encoding="utf-8") as f:
            json.dump(snapshot, f, indent=2)

        print(f"Parked game as {archive_id}")
        return {
            "ok": True,
            "archiveId": archive_id,
            "label": snapshot["label"],
            "summary": _archive_summary(snapshot, archive_id),
        }

    def archive_and_reset(
        self, label: Optional[str] = None, board_size: Optional[int] = None
    ) -> Dict[str, object]:
        result = self.park_to_archive(label=label)
        self.reset(board_size)
        return result

    def restore_archive(
        self, archive_id: str, *, park_current: bool = True
    ) -> Dict[str, object]:
        """Resume a parked game as the active game."""

        archive_id = _validate_archive_id(archive_id)
        archive_path = ARCHIVES_DIR / f"{archive_id}.json"
        if not archive_path.is_file():
            raise FileNotFoundError("Saved game not found")

        parked_current: Optional[Dict[str, object]] = None
        if park_current and self._has_archivable_content():
            parked_current = self.park_to_archive()

        with open(archive_path, "r", encoding="utf-8") as f:
            state_data = json.load(f)

        self.apply_state_dict(state_data)
        self.save_to_file()
        summary = _archive_summary(state_data, archive_id)
        print(f"Resumed parked game {archive_id}")
        return {
            "ok": True,
            "archiveId": archive_id,
            "label": summary["label"],
            "summary": summary,
            "parkedCurrent": parked_current,
            "boardSize": self.board_size,
            "gameActive": self._is_game_active(),
        }

    @staticmethod
    def list_archives() -> List[Dict[str, object]]:
        if not ARCHIVES_DIR.exists():
            return []

        archives: List[Dict[str, object]] = []
        for path in ARCHIVES_DIR.glob("*.json"):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    state_data = json.load(f)
                archives.append(_archive_summary(state_data, path.stem))
            except (OSError, json.JSONDecodeError) as exc:
                print(f"Warning: Skipping archive {path.name}: {exc}")

        archives.sort(key=lambda entry: float(entry.get("archivedAt") or 0), reverse=True)
        return archives

    @staticmethod
    def load_archive(archive_id: str) -> Dict[str, object]:
        archive_id = _validate_archive_id(archive_id)
        archive_path = ARCHIVES_DIR / f"{archive_id}.json"
        if not archive_path.is_file():
            raise FileNotFoundError("Archive not found")

        with open(archive_path, "r", encoding="utf-8") as f:
            state_data = json.load(f)

        summary = _archive_summary(state_data, archive_id)
        return {
            "ok": True,
            "archive": state_data,
            "summary": summary,
        }

    def clear_save_file(self) -> None:
        """Delete the save file."""
        try:
            if SAVE_FILE.exists():
                SAVE_FILE.unlink()
                print("Save file deleted")
        except Exception as exc:
            print(f"Warning: Failed to delete save file: {exc}")

    def preview_score(
        self, player_id: str, placements: List[Dict[str, int]]
    ) -> Dict[str, object]:
        """Calculate the score for a potential move without playing it."""
        if not placements:
            return {"ok": False, "error": "No tiles provided", "score": 0}

        normalized = []
        for placement in placements:
            try:
                row = int(placement["row"])
                col = int(placement["col"])
                letter = str(placement["letter"]).upper()
                selected_letter = str(placement.get("selectedLetter", letter)).upper()
            except (KeyError, TypeError, ValueError):
                return {"ok": False, "error": "Invalid placement payload", "score": 0}
            if letter not in LETTER_VALUES:
                return {"ok": False, "error": f"Unsupported tile '{letter}'", "score": 0}
            if not (0 <= row < self.board_size and 0 <= col < self.board_size):
                return {"ok": False, "error": "Placement out of bounds", "score": 0}

            if letter == "*":
                if selected_letter in LETTER_VALUES and selected_letter != "*":
                    normalized.append((row, col, selected_letter.lower()))
                else:
                    return {
                        "ok": False,
                        "error": "Universal tile needs a letter",
                        "score": 0,
                    }
            else:
                normalized.append((row, col, letter))

        with self.lock:
            if player_id not in self.players:
                return {"ok": False, "error": "Unknown player", "score": 0}

            placement_map: Dict[Tuple[int, int], str] = {}
            for row, col, letter in normalized:
                if (row, col) in placement_map:
                    return {"ok": False, "error": "Duplicate tile placement", "score": 0}
                if self.board[row][col] is not None:
                    return {
                        "ok": False,
                        "error": "Board position already occupied",
                        "score": 0,
                    }
                placement_map[(row, col)] = letter

            temp_board = [row[:] for row in self.board]
            for (row, col), letter in placement_map.items():
                temp_board[row][col] = letter

            words, score = self._evaluate_words(temp_board, placement_map)

            if score == 0 and placement_map:
                premium_layout = build_premium_layout(self.board_size)
                score = sum(
                    score_word_positions(
                        [(row, col)], temp_board, placement_map, premium_layout
                    )
                    for row, col in placement_map
                )

            bingo = len(placement_map) == RACK_SIZE
            if bingo:
                score += BINGO_BONUS

            # Soft dictionary preview (never blocks; just flags unknowns).
            invalid_preview: List[str] = []
            try:
                invalid_preview = self._find_invalid_words(words)
            except DictionaryLookupError:
                invalid_preview = []

            # Badge at the reading-order end of the primary (longest) word.
            badge_position = None
            if words:
                primary = max(
                    words,
                    key=lambda entry: len(entry.get("positions") or []),
                )
                positions = list(primary.get("positions") or [])
                if positions:
                    rows = {int(p["row"]) for p in positions}
                    if len(rows) == 1:
                        end = max(positions, key=lambda p: int(p["col"]))
                    else:
                        end = max(
                            positions,
                            key=lambda p: (int(p["row"]), int(p["col"])),
                        )
                    badge_position = {
                        "row": int(end["row"]),
                        "col": int(end["col"]),
                    }
            if badge_position is None and placement_map:
                positions = list(placement_map.keys())
                if len(positions) > 1:
                    rows = {row for row, _col in positions}
                    if len(rows) == 1:
                        max_col = max(col for _row, col in positions)
                        badge_position = {"row": positions[0][0], "col": max_col}
                    else:
                        max_row = max(row for row, _col in positions)
                        badge_position = {"row": max_row, "col": positions[0][1]}
                else:
                    badge_position = {
                        "row": positions[0][0],
                        "col": positions[0][1],
                    }

            return {
                "ok": True,
                "score": score,
                "bingo": bingo,
                "words": words,
                "badgePosition": badge_position,
                "invalidWords": invalid_preview,
                "dictionaryOk": not invalid_preview,
            }

    @staticmethod
    def delete_archive(archive_id: str) -> Dict[str, object]:
        archive_id = _validate_archive_id(archive_id)
        archive_path = ARCHIVES_DIR / f"{archive_id}.json"
        if not archive_path.exists():
            raise FileNotFoundError("Archive not found")
        archive_path.unlink()
        return {"ok": True, "archiveId": archive_id}


GAME_STATE = _init_game_state()
_sync_tracked_mtime()


class ThreadingHTTPServer(socketserver.ThreadingMixIn, HTTPServer):
    daemon_threads = True


class ScrabbleRequestHandler(BaseHTTPRequestHandler):
    """HTTP handler serving both the API and frontend assets."""

    server_version = "ScrabbleServer/1.0"

    def _admin_token(self) -> Optional[str]:
        return self.headers.get("X-Admin-Token") or self.headers.get("x-admin-token")

    def _deny_unless_host(self, player_id: Optional[str]) -> bool:
        """Return True if the request was rejected (response already sent)."""
        error = GAME_STATE.require_host(player_id, self._admin_token())
        if error:
            self._send_json({"ok": False, "error": error}, status=HTTPStatus.FORBIDDEN)
            return True
        return False

    def do_GET(self) -> None:  # noqa: N802 - required name from BaseHTTPRequestHandler
        parsed = urlparse(self.path)
        if parsed.path == "/" or parsed.path == "":
            self._serve_static("index.html", content_type="text/html; charset=utf-8")
            return

        if parsed.path.startswith("/static/"):
            relative = parsed.path[len("/static/") :]
            self._serve_static(relative)
            return

        if parsed.path == "/state":
            params = parse_qs(parsed.query)
            player_id = params.get("playerId", [None])[0]
            state = GAME_STATE.get_state(player_id)
            self._send_json(state)
            return

        if parsed.path == "/health":
            self._send_json({"status": "ok"})
            return

        if parsed.path == "/archives":
            self._send_json({"ok": True, "archives": GameState.list_archives()})
            return

        if parsed.path.startswith("/archive/"):
            archive_id = parsed.path[len("/archive/") :].strip("/")
            try:
                result = GameState.load_archive(archive_id)
            except ValueError as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=HTTPStatus.BAD_REQUEST)
                return
            except FileNotFoundError:
                self._send_json({"ok": False, "error": "Saved game not found"}, status=HTTPStatus.NOT_FOUND)
                return
            self._send_json(result)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)

        if parsed.path == "/join":
            payload = self._read_json_body()
            if payload is None:
                return
            name = str(payload.get("name", "Player"))
            requested_player_id = payload.get("playerId")
            player_id_arg = str(requested_player_id) if requested_player_id else None
            try:
                result = GAME_STATE.add_player(name, player_id=player_id_arg)
            except PermissionError as exc:
                self._send_json(
                    {"ok": False, "error": str(exc)},
                    status=HTTPStatus.FORBIDDEN,
                )
                return
            except ValueError as exc:
                self._send_json(
                    {"ok": False, "error": str(exc)},
                    status=HTTPStatus.BAD_REQUEST,
                )
                return
            self._send_json(result)
            return

        if parsed.path == "/play":
            payload = self._read_json_body()
            if payload is None:
                return
            player_id = payload.get("playerId")
            placements = payload.get("placements", [])
            if not isinstance(placements, list):
                self._send_json({"ok": False, "error": "Placements must be a list"}, status=HTTPStatus.BAD_REQUEST)
                return
            result = GAME_STATE.play_tiles(str(player_id), placements)
            status = HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_REQUEST
            self._send_json(result, status=status)
            return

        if parsed.path == "/exchange":
            payload = self._read_json_body()
            if payload is None:
                return
            player_id = payload.get("playerId")
            tiles = payload.get("tiles", [])
            if not isinstance(tiles, list):
                self._send_json(
                    {"ok": False, "error": "tiles must be a list"},
                    status=HTTPStatus.BAD_REQUEST,
                )
                return
            result = GAME_STATE.exchange_tiles(str(player_id), tiles)
            status = HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_REQUEST
            self._send_json(result, status=status)
            return

        if parsed.path == "/preview":
            payload = self._read_json_body()
            if payload is None:
                return
            player_id = payload.get("playerId")
            placements = payload.get("placements", [])
            if not isinstance(placements, list):
                self._send_json({"ok": False, "error": "Placements must be a list"}, status=HTTPStatus.BAD_REQUEST)
                return
            result = GAME_STATE.preview_score(str(player_id), placements)
            self._send_json(result)
            return

        if parsed.path == "/set-board-size":
            payload = self._read_json_body()
            if payload is None:
                return
            board_size = payload.get("boardSize")
            if not isinstance(board_size, int):
                self._send_json({"ok": False, "error": "boardSize must be an integer"}, status=HTTPStatus.BAD_REQUEST)
                return
            try:
                GAME_STATE.set_board_size(board_size)
                self._send_json({"ok": True, "boardSize": board_size})
            except (PermissionError, ValueError) as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=HTTPStatus.BAD_REQUEST)
            return

        if parsed.path == "/reset":
            payload = self._read_json_body() if self.headers.get("Content-Length") else {}
            payload = payload or {}
            player_id = payload.get("playerId")
            if self._deny_unless_host(str(player_id) if player_id else None):
                return
            board_size = payload.get("boardSize")
            try:
                GAME_STATE.reset(board_size)
                self._send_json({"ok": True})
            except ValueError as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=HTTPStatus.BAD_REQUEST)
            return

        if parsed.path == "/clear-save":
            payload = self._read_json_body() if self.headers.get("Content-Length") else {}
            payload = payload or {}
            player_id = payload.get("playerId")
            if self._deny_unless_host(str(player_id) if player_id else None):
                return
            GAME_STATE.clear_save_file()
            GAME_STATE.reset()
            self._send_json({"ok": True, "message": "Save file cleared and game reset"})
            return

        if parsed.path == "/archive":
            payload = self._read_json_body() if self.headers.get("Content-Length") else {}
            payload = payload or {}
            player_id = payload.get("playerId")
            if self._deny_unless_host(str(player_id) if player_id else None):
                return
            label = None
            board_size = None
            if payload.get("label"):
                label = str(payload.get("label"))
            if payload.get("boardSize") is not None:
                board_size = payload.get("boardSize")
                if not isinstance(board_size, int):
                    self._send_json(
                        {"ok": False, "error": "boardSize must be an integer"},
                        status=HTTPStatus.BAD_REQUEST,
                    )
                    return
            try:
                result = GAME_STATE.archive_and_reset(label=label, board_size=board_size)
            except ValueError as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=HTTPStatus.BAD_REQUEST)
                return
            self._send_json(result)
            return

        if parsed.path == "/archive/delete":
            payload = self._read_json_body()
            if payload is None:
                return
            player_id = payload.get("playerId")
            if self._deny_unless_host(str(player_id) if player_id else None):
                return
            archive_id = payload.get("archiveId")
            if not archive_id:
                self._send_json(
                    {"ok": False, "error": "archiveId is required"},
                    status=HTTPStatus.BAD_REQUEST,
                )
                return
            try:
                result = GameState.delete_archive(str(archive_id))
            except ValueError as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=HTTPStatus.BAD_REQUEST)
                return
            except FileNotFoundError:
                self._send_json(
                    {"ok": False, "error": "Saved game not found"},
                    status=HTTPStatus.NOT_FOUND,
                )
                return
            self._send_json(result)
            return

        if parsed.path == "/restore":
            payload = self._read_json_body()
            if payload is None:
                return
            player_id = payload.get("playerId")
            if self._deny_unless_host(str(player_id) if player_id else None):
                return
            archive_id = payload.get("archiveId")
            if not archive_id:
                self._send_json(
                    {"ok": False, "error": "archiveId is required"},
                    status=HTTPStatus.BAD_REQUEST,
                )
                return
            park_current = bool(payload.get("parkCurrent", True))
            try:
                result = GAME_STATE.restore_archive(
                    str(archive_id),
                    park_current=park_current,
                )
            except ValueError as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=HTTPStatus.BAD_REQUEST)
                return
            except FileNotFoundError:
                self._send_json({"ok": False, "error": "Saved game not found"}, status=HTTPStatus.NOT_FOUND)
                return
            self._send_json(result)
            return

        if parsed.path == "/pass":
            payload = self._read_json_body()
            if payload is None:
                return
            player_id = payload.get("playerId")
            result = GAME_STATE.pass_turn(str(player_id))
            status = HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_REQUEST
            self._send_json(result, status=status)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    def _serve_static(self, relative_path: str, content_type: Optional[str] = None) -> None:
        safe_path = Path(os.path.normpath(relative_path)).as_posix()
        if safe_path.startswith("../") or safe_path.startswith("/" ):
            self.send_error(HTTPStatus.FORBIDDEN, "Forbidden")
            return

        target = STATIC_ROOT / safe_path
        if not target.exists() or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Asset not found")
            return

        if content_type is None:
            content_type = self._guess_mime_type(target.suffix)
        try:
            with target.open("rb") as fh:
                data = fh.read()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except OSError:
            self.send_error(HTTPStatus.INTERNAL_SERVER_ERROR, "Failed to read asset")

    def _read_json_body(self) -> Optional[Dict[str, object]]:
        length_header = self.headers.get("Content-Length")
        if not length_header:
            self.send_error(HTTPStatus.LENGTH_REQUIRED, "Missing content length")
            return None
        try:
            length = int(length_header)
        except ValueError:
            self.send_error(HTTPStatus.BAD_REQUEST, "Invalid content length")
            return None
        body = self.rfile.read(length)
        try:
            return json.loads(body.decode("utf-8"))
        except json.JSONDecodeError:
            self.send_error(HTTPStatus.BAD_REQUEST, "Invalid JSON body")
            return None

    def _send_json(self, payload: Dict[str, object], status: HTTPStatus = HTTPStatus.OK) -> None:
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    @staticmethod
    def _guess_mime_type(suffix: str) -> str:
        return {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".svg": "image/svg+xml",
        }.get(suffix.lower(), "application/octet-stream")

    def log_message(self, format: str, *args) -> None:  # noqa: A003 - keep BaseHTTPRequestHandler API
        if os.environ.get("SCRABBLE_SERVER_VERBOSE"):
            super().log_message(format, *args)


class DevReloaderHandler(ScrabbleRequestHandler):
    """Reloads server.py before each request so code edits apply without a restart."""

    server_version = "ScrabbleServer/1.0-dev"

    def _apply_dev_reload(self) -> None:
        module = _dev_server_module()
        module._maybe_reload_dev_module()
        type(self).__bases__ = (module.ScrabbleRequestHandler,)

    def do_GET(self) -> None:  # noqa: N802
        self._apply_dev_reload()
        super().do_GET()

    def do_POST(self) -> None:  # noqa: N802
        self._apply_dev_reload()
        super().do_POST()


def run_server(port: int = 8000) -> None:
    server_address = ("", port)
    handler = DevReloaderHandler if _dev_reload_enabled() else ScrabbleRequestHandler
    httpd = ThreadingHTTPServer(server_address, handler)
    addresses = discover_host_ips()
    print("Scrabble server running:")
    if handler is DevReloaderHandler:
        print("  Dev reload: ON (edit server.py; refresh browser for static files)")
        print("  Dev reload: set SCRABBLE_DEV=0 to disable")
    print(f"  Local:   http://localhost:{port}")
    for ip in addresses:
        if ip.startswith("127."):
            continue
        print(f"  Network: http://{ip}:{port}")
    if all(addr.startswith("127.") for addr in addresses):
        print("  (No network address detected; check your connection.)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server")
        httpd.server_close()


if __name__ == "__main__":
    run_server()
