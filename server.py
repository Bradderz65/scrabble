#!/usr/bin/env python3
"""Scrabble game server providing REST endpoints and static assets."""

from __future__ import annotations

import json
import os
import random
import threading
import time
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
SAVE_FILE = PROJECT_ROOT / "game_save.json"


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


@lru_cache(maxsize=4096)
def is_valid_word(word: str) -> bool:
    """Return True if the word exists according to dictionaryapi.dev."""

    if not word:
        return False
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
                # Successful lookups return a JSON array; we do not need the payload contents
                return True
            raise DictionaryLookupError(f"Unexpected dictionary response status {status}")
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return False
        raise DictionaryLookupError(f"Dictionary API HTTP error {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise DictionaryLookupError("Dictionary API unreachable") from exc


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

    def _is_game_active(self) -> bool:
        return any(cell is not None for row in self.board for cell in row) or bool(
            self.move_history
        )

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
        self.clear_save_file()
        self.save_to_file()

    def add_player(self, name: str) -> Dict[str, object]:
        name = name.strip() or "Player"
        with self.lock:
            game_active = self._is_game_active()
            if game_active and self.players:
                raise PermissionError("Game already in progress")
            
            # Check if a player with the same name already exists (case-insensitive)
            normalized_name = name[:32]
            for player in self.players.values():
                if player["name"].lower() == normalized_name.lower():
                    raise ValueError(f"A player with the name '{normalized_name}' has already joined")
            
            player_id = uuid.uuid4().hex
            rack = self._draw_tiles(7)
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
            
            result = {
                "playerId": player_id,
                "rack": list(rack),
                "name": self.players[player_id]["name"],
                "score": 0,
            }
        
        self.save_to_file()
        return result

    def get_state(self, player_id: Optional[str]) -> Dict[str, object]:
        with self.lock:
            board_repr = [[cell for cell in row] for row in self.board]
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
            if self.turn_order:
                current_index = min(self.current_turn_index, len(self.turn_order) - 1)
                current_player_id = self.turn_order[current_index]
                if current_player_id not in self.players:
                    current_player_id = None

            response: Dict[str, object] = {
                "board": board_repr,
                "boardSize": self.board_size,
                "players": players,
                "tileBagCount": len(self.tile_bag),
                "recentMoves": self.move_history[-5:],
                "currentPlayerId": current_player_id,
                "currentPlayerName": self.players.get(current_player_id, {}).get("name"),
                "gameActive": game_active,
                "joinOpen": not game_active,
                "lobbyPlayers": lobby_players,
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
                # For universal tiles, get the selected letter
                selected_letter = str(placement.get("selectedLetter", letter)).upper()
            except (KeyError, TypeError, ValueError):
                return {"ok": False, "error": "Invalid placement payload"}
            
            # Check if the tile being placed is valid
            if letter not in LETTER_VALUES:
                return {"ok": False, "error": f"Unsupported tile '{letter}'"}
            
            # For universal tiles, validate the selected letter
            if letter == "*":
                if selected_letter not in LETTER_VALUES or selected_letter == "*":
                    return {"ok": False, "error": "Universal tile must be assigned a valid letter"}
                # Use the selected letter for board placement and scoring
                normalized.append((row, col, letter, selected_letter))
            else:
                if not (0 <= row < self.board_size and 0 <= col < self.board_size):
                    return {"ok": False, "error": "Placement out of bounds"}
                normalized.append((row, col, letter, letter))

        with self.lock:
            if player_id not in self.players:
                return {"ok": False, "error": "Unknown player"}

            player = self.players[player_id]
            rack_counter = Counter(player["rack"])

            if self.turn_order:
                self.turn_order = [pid for pid in self.turn_order if pid in self.players]
                if not self.turn_order:
                    self.turn_order.append(player_id)
                    self.current_turn_index = 0
                self.current_turn_index %= len(self.turn_order)
                expected_player_id = self.turn_order[self.current_turn_index]
                if player_id != expected_player_id:
                    current_name = self.players.get(expected_player_id, {}).get("name", "another player")
                    return {
                        "ok": False,
                        "error": f"It's {current_name}'s turn.",
                    }

            placement_map: Dict[Tuple[int, int], str] = {}
            tile_to_letter_map: Dict[Tuple[int, int], Tuple[str, str]] = {}  # Maps position to (original_tile, actual_letter)
            for row, col, original_tile, actual_letter in normalized:
                if (row, col) in placement_map:
                    return {"ok": False, "error": "Duplicate tile placement"}
                if self.board[row][col] is not None:
                    return {"ok": False, "error": "Board position already occupied"}
                if rack_counter[original_tile] <= 0:
                    return {"ok": False, "error": f"Tile '{original_tile}' not in rack"}
                rack_counter[original_tile] -= 1
                placement_map[(row, col)] = actual_letter  # Use actual letter for board
                tile_to_letter_map[(row, col)] = (original_tile, actual_letter)

            if len(placement_map) > 1:
                rows = {row for row, _col in placement_map}
                cols = {col for _row, col in placement_map}
                if len(rows) != 1 and len(cols) != 1:
                    return {"ok": False, "error": "Tiles must align in a single row or column"}

            board_empty = all(cell is None for row in self.board for cell in row)
            if board_empty:
                center_row, center_col = (self.board_size // 2, self.board_size // 2)
                if (center_row, center_col) not in placement_map:
                    return {"ok": False, "error": "First move must cover the center tile"}

            touches_existing = False
            for row, col in placement_map:
                if self._touches_existing_tile(row, col):
                    touches_existing = True

            if not board_empty and not touches_existing:
                return {"ok": False, "error": "Move must connect to existing tiles"}

            if len(placement_map) > 1:
                if len({row for row, _ in placement_map}) == 1:
                    row = next(iter({row for row, _ in placement_map}))
                    columns = sorted(col for _row, col in placement_map)
                    for idx in range(columns[0], columns[-1] + 1):
                        if (row, idx) not in placement_map and self.board[row][idx] is None:
                            return {"ok": False, "error": "Placed tiles must form a continuous word"}
                else:
                    col = next(iter({col for _, col in placement_map}))
                    rows_sorted = sorted(row for row, _col in placement_map)
                    for idx in range(rows_sorted[0], rows_sorted[-1] + 1):
                        if (idx, col) not in placement_map and self.board[idx][col] is None:
                            return {"ok": False, "error": "Placed tiles must form a continuous word"}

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
                return {"ok": False, "error": f"Invalid word: {readable}"}
            if score == 0:
                # Fallback: award at least the placed tile values
                score = sum(LETTER_VALUES[letter] for letter in placement_map.values())

            for (row, col), letter in placement_map.items():
                self.board[row][col] = letter
                # Remove the original tile from rack (not the selected letter for universal tiles)
                original_tile = tile_to_letter_map[(row, col)][0]
                player["rack"].remove(original_tile)
                # Decrement universal tile counter if using a universal tile
                if original_tile == "*":
                    current_count = player.get("universalTiles", 0)
                    player["universalTiles"] = max(0, current_count - 1)

            # Return all remaining tiles to the bag (except universal tiles)
            tiles_to_return = [tile for tile in player["rack"] if tile != "*"]
            universal_tiles = [tile for tile in player["rack"] if tile == "*"]
            self.tile_bag.extend(tiles_to_return)
            random.shuffle(self.tile_bag)
            
            # Draw 7 new tiles (or as many as available)
            player["rack"] = universal_tiles[:]  # Keep universal tiles
            drawn = self._draw_tiles(min(7 - len(player["rack"]), len(self.tile_bag)))
            player["rack"].extend(drawn)
            random.shuffle(player["rack"])
            
            # Update regular score
            old_score = int(player["score"])
            player["score"] = old_score + score
            
            # Award meta points (1 meta point per 8 regular points earned)
            meta_points_earned = score // 8
            old_meta_points = player.get("metaPoints", 0)
            new_meta_points = old_meta_points + meta_points_earned
            player["metaPoints"] = new_meta_points
            
            # Award universal tiles (1 universal tile per 2 meta points, max 1 universal tile at a time)
            current_universal_tiles = player.get("universalTiles", 0)
            if new_meta_points >= 2 and current_universal_tiles == 0:
                tiles_to_award = new_meta_points // 2
                already_awarded = old_meta_points // 2
                new_tiles = tiles_to_award - already_awarded
                if new_tiles > 0:
                    # Cap at 1 universal tile maximum
                    player["universalTiles"] = 1
                    # Add 1 universal tile to rack (represented as "*")
                    player["rack"].append("*")

            move_record = {
                "playerId": player_id,
                "playerName": player["name"],
                "placements": [
                    {"row": row, "col": col, "letter": letter}
                    for (row, col), letter in placement_map.items()
                ],
                "words": words,
                "score": score,
                "timestamp": time.time(),
            }
            self.move_history.append(move_record)

            self.last_move = move_record
            self.last_word_positions = self._select_primary_word_positions(
                words, placement_map
            )

            self._advance_turn()

            result = {
                "ok": True,
                "score": score,
                "totalScore": player["score"],
                "rack": list(player["rack"]),
                "words": words,
                "tileBagCount": len(self.tile_bag),
            }
        
        self.save_to_file()
        return result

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
        """Evaluate words formed by placements, adding up letter values."""
        seen: set[Tuple[Tuple[int, int], ...]] = set()
        words: List[Dict[str, object]] = []
        total_points = 0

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
                
                word = "".join(letters)
                
                # Simple scoring: just add up letter values
                word_score = sum(LETTER_VALUES[letter] for letter in letters if letter)
                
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
            if player_id not in self.players:
                return {"ok": False, "error": "Unknown player"}

            # Check if it's the player's turn
            if self.turn_order:
                self.turn_order = [pid for pid in self.turn_order if pid in self.players]
                if not self.turn_order:
                    self.turn_order.append(player_id)
                    self.current_turn_index = 0
                self.current_turn_index %= len(self.turn_order)
                expected_player_id = self.turn_order[self.current_turn_index]
                if player_id != expected_player_id:
                    current_name = self.players.get(expected_player_id, {}).get("name", "another player")
                    return {
                        "ok": False,
                        "error": f"It's {current_name}'s turn.",
                    }

            # Record the pass in move history
            player = self.players[player_id]
            pass_record = {
                "playerId": player_id,
                "playerName": player["name"],
                "placements": [],
                "words": [],
                "score": 0,
                "timestamp": time.time(),
                "pass": True,  # Mark this as a pass turn
            }
            self.move_history.append(pass_record)

            # Advance to next player
            self._advance_turn()

            result = {
                "ok": True,
                "message": "Turn passed successfully",
                "nextPlayerName": self.players.get(self.turn_order[self.current_turn_index], {}).get("name", "Unknown") if self.turn_order else None,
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

    def save_to_file(self) -> None:
        """Save the current game state to a file."""
        if not self.auto_save:
            return
        
        with self.lock:
            state_data = {
                "board_size": self.board_size,
                "board": self.board,
                "players": self.players,
                "tile_bag": self.tile_bag,
                "move_history": self.move_history,
                "turn_order": self.turn_order,
                "current_turn_index": self.current_turn_index,
                "last_move": self.last_move,
                "last_word_positions": self.last_word_positions,
                "saved_at": time.time(),
            }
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
            
            with self.lock:
                self.board_size = state_data.get("board_size", DEFAULT_BOARD_SIZE)
                self.board = state_data.get("board", [[None for _ in range(self.board_size)] for _ in range(self.board_size)])
                self.players = state_data.get("players", {})
                self.tile_bag = state_data.get("tile_bag", create_tile_bag())
                self.move_history = state_data.get("move_history", [])
                self.turn_order = state_data.get("turn_order", [])
                self.current_turn_index = state_data.get("current_turn_index", 0)
                self.last_move = state_data.get("last_move")
                self.last_word_positions = state_data.get("last_word_positions", [])
                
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
                # For universal tiles, get the selected letter
                selected_letter = str(placement.get("selectedLetter", letter)).upper()
            except (KeyError, TypeError, ValueError):
                return {"ok": False, "error": "Invalid placement payload", "score": 0}
            if letter not in LETTER_VALUES:
                return {"ok": False, "error": f"Unsupported tile '{letter}'", "score": 0}
            if not (0 <= row < self.board_size and 0 <= col < self.board_size):
                return {"ok": False, "error": "Placement out of bounds", "score": 0}
            
            # For universal tiles, use the selected letter for scoring preview
            if letter == "*":
                if selected_letter in LETTER_VALUES and selected_letter != "*":
                    normalized.append((row, col, selected_letter))
                else:
                    # If no letter selected yet, can't calculate score
                    return {"ok": False, "error": "Universal tile needs a letter", "score": 0}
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
                    return {"ok": False, "error": "Board position already occupied", "score": 0}
                placement_map[(row, col)] = letter

            # Create temporary board with the placements
            temp_board = [row[:] for row in self.board]
            for (row, col), letter in placement_map.items():
                temp_board[row][col] = letter

            # Calculate score
            words, score = self._evaluate_words(temp_board, placement_map)
            
            if score == 0 and placement_map:
                # Fallback: award at least the placed tile values
                score = sum(LETTER_VALUES[letter] for letter in placement_map.values())

            # Find the position for the score badge (last tile in the word)
            badge_position = None
            if placement_map:
                positions = list(placement_map.keys())
                if len(positions) > 1:
                    rows = {row for row, _col in positions}
                    cols = {col for _row, col in positions}
                    if len(rows) == 1:  # Horizontal word
                        max_col = max(col for _row, col in positions)
                        badge_position = {"row": positions[0][0], "col": max_col}
                    else:  # Vertical word
                        max_row = max(row for row, _col in positions)
                        badge_position = {"row": max_row, "col": positions[0][1]}
                else:
                    # Single tile
                    badge_position = {"row": positions[0][0], "col": positions[0][1]}

            return {
                "ok": True,
                "score": score,
                "words": words,
                "badgePosition": badge_position,
            }


GAME_STATE = GameState()
# Load saved game state if it exists
if GAME_STATE.load_from_file():
    print("Resuming saved game")
else:
    print("Starting new game")


class ThreadingHTTPServer(socketserver.ThreadingMixIn, HTTPServer):
    daemon_threads = True


class ScrabbleRequestHandler(BaseHTTPRequestHandler):
    """HTTP handler serving both the API and frontend assets."""

    server_version = "ScrabbleServer/1.0"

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

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)

        if parsed.path == "/join":
            payload = self._read_json_body()
            if payload is None:
                return
            name = str(payload.get("name", "Player"))
            try:
                result = GAME_STATE.add_player(name)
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
            board_size = payload.get("boardSize") if payload else None
            try:
                GAME_STATE.reset(board_size)
                self._send_json({"ok": True})
            except ValueError as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=HTTPStatus.BAD_REQUEST)
            return

        if parsed.path == "/clear-save":
            GAME_STATE.clear_save_file()
            GAME_STATE.reset()
            self._send_json({"ok": True, "message": "Save file cleared and game reset"})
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


def run_server(port: int = 8000) -> None:
    server_address = ("", port)
    httpd = ThreadingHTTPServer(server_address, ScrabbleRequestHandler)
    addresses = discover_host_ips()
    print("Scrabble server running:")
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
