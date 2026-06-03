let BOARD_SIZE = 15;
let CENTER_INDEX = Math.floor(BOARD_SIZE / 2);
const STORAGE_KEYS = {
  playerId: 'scrabblePlayerId',
  playerName: 'scrabblePlayerName',
  boardSize: 'scrabbleBoardSize',
};
const TOUCH_SNAP_DISTANCE = 3.5;
const MIN_DRAG_DISTANCE = 8; // CSS px; raised to better tolerate finger jitter on taps
const TOUCH_EDGE_AUTOSCROLL_PX = 60; // distance from viewport edge that triggers auto-scroll
const TOUCH_EDGE_AUTOSCROLL_SPEED = 18; // px per animation frame at the edge

// Tile point values (standard Scrabble distribution)
const TILE_VALUES = {
  'A': 1, 'E': 1, 'I': 1, 'O': 1, 'U': 1, 'L': 1, 'N': 1, 'R': 1, 'S': 1, 'T': 1,
  'D': 2, 'G': 2,
  'B': 3, 'C': 3, 'M': 3, 'P': 3,
  'F': 4, 'H': 4, 'V': 4, 'W': 4, 'Y': 4,
  'K': 5,
  'J': 8, 'X': 8,
  'Q': 10, 'Z': 10,
  '*': 0 // Universal tiles
};

let PREMIUM_LAYOUT = new Map();

function regeneratePremiumLayout() {
  const map = new Map();
  const center = Math.floor(BOARD_SIZE / 2);
  const max = BOARD_SIZE - 1;
  
  const add = (coords, className) => {
    coords.forEach(([row, col]) => {
      if (row >= 0 && row < BOARD_SIZE && col >= 0 && col < BOARD_SIZE) {
        const key = makeCellKey(row, col);
        const existing = map.get(key) || [];
        existing.push(className);
        map.set(key, existing);
      }
    });
  };

  // Triple word scores - corners and edges
  add(
    [
      [0, 0],
      [0, center],
      [0, max],
      [center, 0],
      [center, max],
      [max, 0],
      [max, center],
      [max, max],
    ],
    'tw',
  );

  // Double word scores - symmetric diagonal pattern
  const dwCoords = [];
  const numDW = Math.min(4, Math.floor(center / 2));
  for (let i = 1; i <= numDW; i++) {
    const offset = Math.floor(i * (center / (numDW + 1)));
    if (offset > 0 && offset < center) {
      dwCoords.push([offset, offset]);
      dwCoords.push([offset, max - offset]);
      dwCoords.push([max - offset, offset]);
      dwCoords.push([max - offset, max - offset]);
    }
  }
  dwCoords.push([center, center]);
  add(dwCoords, 'dw');

  // Triple letter scores - symmetrical pattern
  const tlCoords = [];
  const quarterPoint = Math.floor(BOARD_SIZE / 4);
  const threeQuarter = BOARD_SIZE - 1 - quarterPoint;
  
  if (BOARD_SIZE >= 9) {
    // Add TL in a symmetric pattern
    for (let offset = 1; offset <= 2; offset++) {
      const pos = Math.floor(BOARD_SIZE * (offset / 6));
      if (pos > 0 && pos < BOARD_SIZE - 1) {
        tlCoords.push([pos, center]);
        tlCoords.push([max - pos, center]);
        tlCoords.push([center, pos]);
        tlCoords.push([center, max - pos]);
      }
    }
    // Corner positions
    if (quarterPoint > 1 && quarterPoint < max - 1) {
      tlCoords.push([quarterPoint, quarterPoint]);
      tlCoords.push([quarterPoint, threeQuarter]);
      tlCoords.push([threeQuarter, quarterPoint]);
      tlCoords.push([threeQuarter, threeQuarter]);
    }
  }
  if (tlCoords.length > 0) {
    add(tlCoords, 'tl');
  }

  // Double letter scores - balanced scattered pattern
  const dlCoords = [];
  const dlSpacing = Math.max(2, Math.floor(BOARD_SIZE / 5));
  for (let i = 1; i < BOARD_SIZE - 1; i += dlSpacing) {
    for (let j = 1; j < BOARD_SIZE - 1; j += dlSpacing) {
      const key = makeCellKey(i, j);
      if (!map.has(key)) {
        dlCoords.push([i, j]);
      }
    }
  }
  // Add some at specific symmetric positions
  const dlOffset = Math.max(1, Math.floor(BOARD_SIZE / 6));
  if (dlOffset < center) {
    [[dlOffset, center], [max - dlOffset, center], [center, dlOffset], [center, max - dlOffset]].forEach(coord => {
      const key = makeCellKey(coord[0], coord[1]);
      if (!map.has(key)) {
        dlCoords.push(coord);
      }
    });
  }
  
  if (dlCoords.length > 0) {
    add(dlCoords.slice(0, Math.min(dlCoords.length, Math.floor(BOARD_SIZE * 1.5))), 'dl');
  }

  // Center tile (overrides DW if present)
  add([[center, center]], 'center');
  PREMIUM_LAYOUT = map;
}

// Initialize premium layout
regeneratePremiumLayout();

const boardEl = document.getElementById('board');
const rackEl = document.getElementById('rack');
const scoreboardEl = document.getElementById('scoreboard');
const movesEl = document.getElementById('recent-moves');
const statusMessageEl = document.getElementById('status-message');
const bagInfoEl = document.getElementById('bag-info');
const playerMetaEl = document.getElementById('player-meta');
const gridSizeOverlayEl = document.getElementById('grid-size-overlay');
const gridSizeBtns = document.querySelectorAll('.grid-size-btn');
const startGameBtn = document.getElementById('start-game-btn');
const joinOverlayEl = document.getElementById('join-overlay');
const joinFormEl = document.getElementById('join-form');
const playerNameInput = document.getElementById('player-name');
const submitMoveBtn = document.getElementById('submit-move');
const clearMoveBtn = document.getElementById('clear-move');
const shuffleRackBtn = document.getElementById('shuffle-rack');
const passTurnBtn = document.getElementById('pass-turn');
const resetBtn = document.getElementById('reset-game');
const clearSaveBtn = document.getElementById('clear-save');
const dangerMenuBtn = document.getElementById('danger-menu-btn');
const dangerMenu = document.getElementById('danger-menu');
const fullscreenBtn = document.getElementById('fullscreen-toggle');
const lobbyInfoEl = document.getElementById('lobby-info');
const lobbyStatusEl = document.getElementById('lobby-status');
const lobbyPlayerListEl = document.getElementById('lobby-player-list');
const joinSubmitBtn = document.getElementById('join-submit');
const joinErrorEl = document.getElementById('join-error');
const appShellEl = document.querySelector('.app-shell');
const metaPointsValueEl = document.getElementById('meta-points-value');
const universalTilesIndicatorEl = document.getElementById('universal-tiles-indicator');
const letterPickerOverlayEl = document.getElementById('letter-picker-overlay');
const letterPickerGridEl = document.getElementById('letter-picker-grid');
const letterPickerCancelBtn = document.getElementById('letter-picker-cancel');

let playerId = localStorage.getItem(STORAGE_KEYS.playerId) || null;
let playerName = localStorage.getItem(STORAGE_KEYS.playerName) || '';
let pendingPlacements = {}; // key -> { letter, tileIndex }
let lastState = null;
let pollTimer = null;
let isFetchingState = false;
let currentDragTile = null;
let touchDragState = null;
let touchStartPosition = null;
let touchPrimaryId = null; // identifier of the touch we are tracking
let touchMoveRaf = null; // rAF handle for throttled shadow/hover updates
let touchLastHoverKey = null; // last cell key under finger, to avoid redundant DOM ops
let touchAutoScrollRaf = null; // rAF handle for auto-scroll loop
let touchAutoScrollVec = { x: 0, y: 0 };
let touchLatestPoint = null; // {x, y} of the most recent touch position
let canPlayThisTurn = false;
let lastAnimatedMoveTimestamp = null;
let cachedLastWord = { cells: [], score: null, timestamp: null };
let previewScoreData = null;
let shuffledRack = null; // Stores the player's custom shuffled rack order
let universalTileSelections = {}; // Maps cellKey to selected letter for universal tiles
let pendingUniversalTile = null; // {row, col, tileIndex} - Waiting for letter selection

function initLetterPicker() {
  // Create letter buttons A-Z
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  letterPickerGridEl.innerHTML = '';
  letters.forEach(letter => {
    const btn = document.createElement('button');
    btn.className = 'letter-picker-btn';
    btn.textContent = letter;
    btn.dataset.letter = letter;
    btn.type = 'button';
    letterPickerGridEl.appendChild(btn);
  });
}

function showLetterPicker(row, col, tileIndex) {
  pendingUniversalTile = { row, col, tileIndex };
  letterPickerOverlayEl.classList.remove('hidden');
  document.body.style.overflow = 'hidden'; // Prevent background scrolling
}

function hideLetterPicker() {
  letterPickerOverlayEl.classList.add('hidden');
  document.body.style.overflow = '';
  pendingUniversalTile = null;
}

function handleLetterSelection(letter) {
  if (!pendingUniversalTile) {
    return;
  }
  
  const { row, col, tileIndex } = pendingUniversalTile;
  const key = makeCellKey(row, col);
  
  // Store the selection
  universalTileSelections[key] = letter;
  
  // Place the tile with the selected letter
  pendingPlacements[key] = {
    letter: '*',
    tileIndex: tileIndex,
    selectedLetter: letter,
  };
  
  hideLetterPicker();
  redraw();
  fetchPreviewScore();
}

function init() {
  initLetterPicker();
  attachEventHandlers();
  if (playerName) {
    playerNameInput.value = playerName;
  }
  
  // Check if we need to show the grid size selector
  fetchState().then(() => {
    if (!lastState) return;
    
    const gameActive = lastState.gameActive;
    const hasPlayers = lastState.lobbyPlayers && lastState.lobbyPlayers.length > 0;
    
    // If we have a playerId but server doesn't recognize us (no yourRack), clear it
    if (playerId && !lastState.yourRack) {
      console.log('Clearing stale playerId');
      playerId = null;
      localStorage.removeItem(STORAGE_KEYS.playerId);
    }
    
    if (!gameActive && !hasPlayers && !playerId) {
      // No game, no players - show grid size selector
      showGridSizeOverlay();
    } else if (!playerId) {
      // Game exists or has players - show join overlay
      hideGridSizeOverlay();
      showJoinOverlay();
    } else {
      // Valid playerId and in game
      hideGridSizeOverlay();
      hideJoinOverlay();
    }
    
    // Update board size from server
    if (lastState.boardSize) {
      updateBoardSize(lastState.boardSize);
    }
  });
  
  startPolling();
}

function attachEventHandlers() {
  joinFormEl.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = playerNameInput.value.trim();
    if (!name) {
      joinErrorEl.textContent = 'Enter a name to join the game.';
      joinErrorEl.classList.remove('hidden');
      return;
    }
    await joinGame(name);
  });

  // Clear error message when user starts typing
  playerNameInput.addEventListener('input', () => {
    if (!joinErrorEl.classList.contains('hidden')) {
      joinErrorEl.textContent = '';
      joinErrorEl.classList.add('hidden');
    }
  });

  submitMoveBtn.addEventListener('click', submitMove);
  clearMoveBtn.addEventListener('click', () => {
    if (!canPlayThisTurn) {
      updateStatus('Wait for your turn before managing tiles.', true);
      return;
    }
    pendingPlacements = {};
    universalTileSelections = {};
    previewScoreData = null;
    redraw();
    updateStatus('Pending tiles cleared.', false);
  });

  shuffleRackBtn.addEventListener('click', () => {
    shuffleRack();
  });

  passTurnBtn.addEventListener('click', async () => {
    await passTurn();
  });

  // Dropdown menu toggle
  dangerMenuBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const isHidden = dangerMenu.classList.contains('hidden');
    dangerMenu.classList.toggle('hidden', !isHidden);

    // Position dropdown properly on mobile
    if (!isHidden && window.innerWidth <= 640) {
      // Use setTimeout to ensure the dropdown is rendered before positioning
      setTimeout(() => {
        positionDropdownOnMobile();
      }, 0);
    }
  });

  // Close dropdown when clicking outside
  document.addEventListener('click', (event) => {
    if (!dangerMenu.classList.contains('hidden')) {
      if (!dangerMenu.contains(event.target) && !dangerMenuBtn.contains(event.target)) {
        dangerMenu.classList.add('hidden');
      }
    }
  });

  resetBtn.addEventListener('click', async () => {
    dangerMenu.classList.add('hidden'); // Close dropdown
    if (!confirm('Reset the game? This will start a new game from scratch.')) {
      return;
    }
    await fetch('/reset', { method: 'POST' });
    pendingPlacements = {};
    shuffledRack = null;
    playerId = null;
    playerName = '';
    localStorage.removeItem(STORAGE_KEYS.playerId);
    localStorage.removeItem(STORAGE_KEYS.playerName);
    playerNameInput.value = '';
    stopPolling();
    hideJoinOverlay();
    showGridSizeOverlay();
    startPolling();
    updateStatus('Game reset. Select a grid size to start a new game.', false);
  });

  clearSaveBtn.addEventListener('click', async () => {
    dangerMenu.classList.add('hidden'); // Close dropdown
    if (!confirm('⚠️ Clear ALL saved game data?\n\nThis will permanently delete:\n• All player progress\n• Board state\n• Tile positions\n• Move history\n\nThis action CANNOT be undone!')) {
      return;
    }
    try {
      const response = await fetch('/clear-save', { method: 'POST' });
      const data = await response.json();
      if (response.ok && data.ok) {
        pendingPlacements = {};
        shuffledRack = null;
        playerId = null;
        playerName = '';
        localStorage.removeItem(STORAGE_KEYS.playerId);
        localStorage.removeItem(STORAGE_KEYS.playerName);
        playerNameInput.value = '';
        stopPolling();
        hideJoinOverlay();
        showGridSizeOverlay();
        startPolling();
        updateStatus('Save cleared successfully. Starting fresh!', false);
      } else {
        updateStatus('Failed to clear save file.', true);
      }
    } catch (error) {
      console.error('Error clearing save:', error);
      updateStatus('Error clearing save file.', true);
    }
  });

  fullscreenBtn.addEventListener('click', () => {
    toggleFullscreen();
  });

  rackEl.addEventListener('dragover', (event) => {
    if (!canPlayThisTurn) {
      return;
    }
    event.preventDefault();
  });

  rackEl.addEventListener('drop', (event) => {
    event.preventDefault();
    if (!canPlayThisTurn) {
      handleInvalidPlacement('Wait for your turn.');
      return;
    }
    const payload = parseDragPayload(event.dataTransfer);
    if (!payload) {
      return;
    }
    if (payload.source === 'board') {
      returnTileToRack(payload);
    }
  });

  // Grid size selection handlers
  gridSizeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      gridSizeBtns.forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
    });
  });

  startGameBtn.addEventListener('click', async () => {
    const selectedBtn = document.querySelector('.grid-size-btn.selected');
    if (!selectedBtn) return;
    
    const boardSize = parseInt(selectedBtn.dataset.size, 10);
    await setBoardSize(boardSize);
  });

  // Handle window resize for responsive board sizing
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (BOARD_SIZE) {
        updateBoardSize(BOARD_SIZE);
      }
    }, 250);
  });

  // Handle orientation change on mobile
  window.addEventListener('orientationchange', () => {
    setTimeout(() => {
      if (BOARD_SIZE) {
        updateBoardSize(BOARD_SIZE);
      }
      // Reposition dropdown if it's open on mobile
      if (!dangerMenu.classList.contains('hidden') && window.innerWidth <= 640) {
        positionDropdownOnMobile();
      }
    }, 300);
  });

  // Letter picker event handlers
  letterPickerGridEl.addEventListener('click', (event) => {
    const btn = event.target.closest('.letter-picker-btn');
    if (btn && btn.dataset.letter) {
      handleLetterSelection(btn.dataset.letter);
    }
  });

  letterPickerCancelBtn.addEventListener('click', () => {
    hideLetterPicker();
  });

  // Close picker when clicking backdrop
  letterPickerOverlayEl.addEventListener('click', (event) => {
    if (event.target.classList.contains('letter-picker-backdrop')) {
      hideLetterPicker();
    }
  });
}

function showGridSizeOverlay() {
  gridSizeOverlayEl.classList.remove('hidden');
  appShellEl.classList.add('blurred');
  
  // Clear any stale player session when starting fresh
  playerId = null;
  localStorage.removeItem(STORAGE_KEYS.playerId);
}

function hideGridSizeOverlay() {
  gridSizeOverlayEl.classList.add('hidden');
  appShellEl.classList.remove('blurred');
}

async function setBoardSize(size) {
  try {
    // Disable the start button to prevent double-clicks
    startGameBtn.disabled = true;
    startGameBtn.textContent = 'Starting...';
    
    const response = await fetch('/set-board-size', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ boardSize: size }),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data?.error || 'Failed to set board size');
    }
    updateBoardSize(size);
    localStorage.setItem(STORAGE_KEYS.boardSize, String(size));
    hideGridSizeOverlay();
    
    // If user has a saved name, auto-join them; otherwise show join overlay
    if (playerName && playerName.trim()) {
      console.log(`Auto-joining as ${playerName}`);
      await joinGame(playerName);
    } else {
      showJoinOverlay();
    }
  } catch (error) {
    console.error(error);
    alert(error.message || 'Failed to set board size. Please try again.');
    // Re-enable button on error
    startGameBtn.disabled = false;
    startGameBtn.textContent = 'Start Game';
  } finally {
    // Re-enable button
    startGameBtn.disabled = false;
    startGameBtn.textContent = 'Start Game';
  }
}

function updateBoardSize(size) {
  BOARD_SIZE = size;
  CENTER_INDEX = Math.floor(BOARD_SIZE / 2);
  
  // Calculate cell size that ensures board ALWAYS fits within constraints
  const isMobile = window.innerWidth <= 640;
  const isTablet = window.innerWidth > 640 && window.innerWidth <= 1024;
  const isFullscreen = document.body.classList.contains('fullscreen-mode');
  
  // Get actual available space based on CSS constraints
  let maxWidth, maxHeight;
  
  if (isMobile) {
    if (isFullscreen) {
      maxWidth = window.innerWidth - 48; // Account for padding/margins
      maxHeight = window.innerHeight * 0.65; // Leave room for rack
    } else {
      maxWidth = window.innerWidth - 32;
      maxHeight = window.innerHeight * 0.80;
    }
  } else if (isTablet) {
    maxWidth = window.innerWidth * 0.90;
    maxHeight = window.innerHeight * 0.70;
  } else {
    maxWidth = window.innerWidth * 0.60;
    maxHeight = window.innerHeight * 0.75;
  }
  
  // Calculate cell size accounting for gaps and padding
  const estimatedPadding = 20; // Total board padding in px
  const estimatedGap = 2 * (BOARD_SIZE - 1); // Gap between cells in px
  const totalOverhead = estimatedPadding + estimatedGap;
  
  const availableWidthForCells = maxWidth - totalOverhead;
  const availableHeightForCells = maxHeight - totalOverhead;
  
  const cellWidthPx = availableWidthForCells / BOARD_SIZE;
  const cellHeightPx = availableHeightForCells / BOARD_SIZE;
  
  // Use the smaller dimension to ensure fit
  const cellSizePx = Math.min(cellWidthPx, cellHeightPx);
  let cellSize = cellSizePx / 16; // Convert to rem
  
  // Apply reasonable limits
  if (isMobile) {
    cellSize = Math.max(0.7, Math.min(4.0, cellSize));
  } else if (isTablet) {
    cellSize = Math.max(1.2, Math.min(3.5, cellSize));
  } else {
    cellSize = Math.max(1.8, Math.min(4.5, cellSize));
  }
  
  // Update board grid template
  boardEl.style.gridTemplateColumns = `repeat(${BOARD_SIZE}, ${cellSize}rem)`;
  boardEl.style.gridTemplateRows = `repeat(${BOARD_SIZE}, ${cellSize}rem)`;
  
  // Regenerate premium layout for new size
  regeneratePremiumLayout();
  
  // Redraw board if state exists
  if (lastState) {
    redraw();
  }
}

async function joinGame(name) {
  try {
    // Clear any previous error
    joinErrorEl.textContent = '';
    joinErrorEl.classList.add('hidden');
    
    const response = await fetch('/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const data = await response.json();
    if (!response.ok || !data.playerId) {
      const error = data?.error || 'Unable to join game';
      throw new Error(error);
    }
    playerId = data.playerId;
    playerName = data.name || name;
    localStorage.setItem(STORAGE_KEYS.playerId, playerId);
    localStorage.setItem(STORAGE_KEYS.playerName, playerName);
    hideJoinOverlay();
    pendingPlacements = {};
    shuffledRack = null;
    updateStatus(`Welcome, ${playerName}!`, false);
    startPolling();
  } catch (error) {
    console.error(error);
    // Show error in the join overlay
    joinErrorEl.textContent = error.message || 'Failed to join the game. Check the server and try again.';
    joinErrorEl.classList.remove('hidden');
  }
}

function startPolling() {
  if (pollTimer) {
    return;
  }
  fetchState();
  pollTimer = window.setInterval(fetchState, 2000);
}

function stopPolling() {
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function fetchState() {
  if (isFetchingState) {
    return;
  }
  isFetchingState = true;
  try {
    const query = playerId ? `?playerId=${encodeURIComponent(playerId)}` : '';
    const response = await fetch(`/state${query}`);
    if (!response.ok) {
      throw new Error('Failed to fetch state');
    }
    const data = await response.json();
    
    // Update board size if it changed on the server
    if (data.boardSize && data.boardSize !== BOARD_SIZE) {
      updateBoardSize(data.boardSize);
    }
    
    if (playerId && !data.yourRack) {
      // Server no longer recognises this player.
      pendingPlacements = {};
      shuffledRack = null;
      playerId = null;
      localStorage.removeItem(STORAGE_KEYS.playerId);
      updateStatus('You have been removed from the game. Join again to continue.', true);
      playerNameInput.value = playerName || '';
      
      // Check if should show grid size overlay
      const gameActive = data.gameActive;
      const hasPlayers = data.lobbyPlayers && data.lobbyPlayers.length > 0;
      if (!gameActive && !hasPlayers) {
        showGridSizeOverlay();
      } else {
        showJoinOverlay();
      }
      stopPolling();
      startPolling();
      return;
    }
    
    // Preserve shuffled rack if tiles haven't changed
    if (shuffledRack && data.yourRack && Array.isArray(data.yourRack)) {
      // Check if the tiles are the same (just potentially in different order)
      const newRackSorted = [...data.yourRack].sort();
      const shuffledRackSorted = [...shuffledRack].sort();
      const tilesMatch = newRackSorted.length === shuffledRackSorted.length &&
        newRackSorted.every((tile, idx) => tile === shuffledRackSorted[idx]);
      
      if (tilesMatch) {
        // Tiles are the same, preserve the shuffled order
        data.yourRack = shuffledRack;
      } else {
        // Tiles have changed (drew new tiles, etc), clear shuffled rack
        shuffledRack = null;
      }
    }
    
    lastState = data;
    redraw();
  } catch (error) {
    console.error(error);
    updateStatus('Lost connection to the server. Retrying...', true);
  } finally {
    isFetchingState = false;
  }
}

function renderLobbyStatus(state) {
  if (!lobbyInfoEl) {
    return;
  }

  const hasJoinOpen = Boolean(state) && Object.prototype.hasOwnProperty.call(state, 'joinOpen');
  const joinOpen = state
    ? hasJoinOpen
      ? Boolean(state.joinOpen)
      : !Boolean(state.gameActive)
    : false;
  const players = state && Array.isArray(state.lobbyPlayers)
    ? state.lobbyPlayers
    : state && Array.isArray(state.players)
    ? state.players
    : [];

  if (joinSubmitBtn) {
    joinSubmitBtn.disabled = !joinOpen;
  }

  if (lobbyStatusEl) {
    let message = 'Connecting to the server…';
    if (state) {
      const names = players
        .map((player) => player && player.name)
        .filter((value) => Boolean(value));
      if (joinOpen) {
        if (names.length === 0) {
          message = 'No game running yet. Join to start one!';
        } else if (names.length === 1) {
          message = `${names[0]} is waiting to start.`;
        } else {
          message = `${names.length} players waiting: ${names.join(', ')}.`;
        }
      } else {
        if (names.length === 0) {
          message = 'Game in progress.';
        } else {
          const plural = names.length === 1 ? '' : 's';
          message = `Game in progress with ${names.length} player${plural}: ${names.join(', ')}.`;
        }
      }
    }
    lobbyStatusEl.textContent = message;
  }

  if (lobbyPlayerListEl) {
    lobbyPlayerListEl.innerHTML = '';
    if (state) {
      players.forEach((player) => {
        if (!player) {
          return;
        }
        const item = document.createElement('li');
        item.className = 'lobby-player-pill';
        if (!joinOpen) {
          item.classList.add('in-progress');
        }
        const name = player.name || 'Player';
        if (!joinOpen && typeof player.score === 'number') {
          item.textContent = `${name} (${player.score})`;
        } else {
          item.textContent = name;
        }
        lobbyPlayerListEl.appendChild(item);
      });
    }
  }
}

function redraw() {
  if (!lastState) {
    // Ensure shuffle button is disabled on initial load
    shuffleRackBtn.classList.add('disabled');
    shuffleRackBtn.disabled = true;
    return;
  }
  renderLobbyStatus(lastState);
  const currentPlayerId = lastState.currentPlayerId || null;
  const currentPlayerName = lastState.currentPlayerName || '';
  const lastMoveTimestamp = lastState.lastMoveTimestamp || null;
  const shouldAnimateWord = Boolean(
    lastMoveTimestamp && lastAnimatedMoveTimestamp !== lastMoveTimestamp,
  );

  const stateWordCells = Array.isArray(lastState.lastWordPositions)
    ? lastState.lastWordPositions
    : Array.isArray(lastState.lastPlaced)
    ? lastState.lastPlaced
    : [];
  const stateWordScore =
    lastState.lastWordScore !== undefined ? lastState.lastWordScore : null;

  if (stateWordCells.length) {
    cachedLastWord = {
      cells: stateWordCells.map((entry) => ({ ...entry })),
      score: stateWordScore,
      timestamp: lastMoveTimestamp,
    };
  }

  const wordInfo = {
    cells: cachedLastWord.cells.slice(),
    score: cachedLastWord.score,
    timestamp: cachedLastWord.timestamp,
  };

  canPlayThisTurn = Boolean(playerId && currentPlayerId && currentPlayerId === playerId);

  if (!canPlayThisTurn && Object.keys(pendingPlacements).length) {
    pendingPlacements = {};
    universalTileSelections = {};
  }

  const board = lastState.board || [];
  purgeInvalidPending(board);
  renderBoard(board, shouldAnimateWord, wordInfo);
  if (shouldAnimateWord && wordInfo.timestamp) {
    lastAnimatedMoveTimestamp = wordInfo.timestamp;
  }
  if (lastState.yourRack) {
    renderRack(lastState.yourRack);
    const baseMeta = `${lastState.yourName || ''} - ${lastState.yourScore || 0} pts`;
    if (canPlayThisTurn) {
      playerMetaEl.textContent = `${baseMeta} - Your turn`;
    } else if (currentPlayerName) {
      playerMetaEl.textContent = `${baseMeta} - Waiting for ${currentPlayerName}`;
    } else {
      playerMetaEl.textContent = baseMeta;
    }
    
    // Update meta points display
    const metaPoints = lastState.yourMetaPoints || 0;
    const universalTilesAvailable = lastState.yourUniversalTiles || 0;
    metaPointsValueEl.textContent = metaPoints;
    
    if (universalTilesAvailable > 0) {
      universalTilesIndicatorEl.textContent = `${universalTilesAvailable} 🎁`;
    } else {
      universalTilesIndicatorEl.textContent = '';
    }
  } else {
    renderRack([]);
    playerMetaEl.textContent = 'Not joined';
    metaPointsValueEl.textContent = '0';
    universalTilesIndicatorEl.textContent = '';
  }
  renderScoreboard(lastState.players || []);
  renderRecentMoves(lastState.recentMoves || []);
  bagInfoEl.textContent = `Tiles remaining: ${lastState.tileBagCount}`;

  rackEl.classList.toggle('disabled', !canPlayThisTurn);
  submitMoveBtn.disabled = !canPlayThisTurn;
  clearMoveBtn.disabled = !canPlayThisTurn;
  shuffleRackBtn.classList.toggle('disabled', !canPlayThisTurn);
  shuffleRackBtn.disabled = !canPlayThisTurn;
  passTurnBtn.classList.toggle('disabled', !canPlayThisTurn);
  passTurnBtn.disabled = !canPlayThisTurn;

  let autoStatus = '';
  if (!playerId) {
    autoStatus = 'Join the game to get a rack of tiles.';
  } else if (canPlayThisTurn) {
    autoStatus = 'Your turn! Place tiles on the board.';
  } else if (currentPlayerName) {
    autoStatus = `Waiting for ${currentPlayerName}...`;
  } else {
    autoStatus = 'Waiting for another player to join.';
  }

  if (!statusMessageEl.textContent || statusMessageEl.dataset.auto === '1') {
    statusMessageEl.textContent = autoStatus;
    statusMessageEl.classList.toggle('error', false);
    statusMessageEl.classList.toggle('success', canPlayThisTurn);
    statusMessageEl.dataset.auto = '1';
  }
}

function renderBoard(board, animateWord, wordInfo) {
  boardEl.innerHTML = '';
  const totalCells = BOARD_SIZE * BOARD_SIZE;
  for (let index = 0; index < totalCells; index += 1) {
    const row = Math.floor(index / BOARD_SIZE);
    const col = index % BOARD_SIZE;
    const cell = document.createElement('div');
    cell.className = 'cell';
    cell.dataset.row = String(row);
    cell.dataset.col = String(col);

    const cellKey = makeCellKey(row, col);
    const premiumClasses = PREMIUM_LAYOUT.get(cellKey);
    if (premiumClasses) {
      premiumClasses.forEach((cls) => cell.classList.add(`premium-${cls}`));
    }

    const boardLetter = board[row]?.[col] || null;
    if (boardLetter) {
      cell.classList.add('occupied');
      const tile = createTile(boardLetter, { locked: true });
      cell.appendChild(tile);
    } else {
      cell.addEventListener('dragover', handleBoardDragOver);
      cell.addEventListener('dragenter', (event) => handleBoardDragEnter(event, row, col));
      cell.addEventListener('dragleave', (event) => handleBoardDragLeave(event, row, col));
      cell.addEventListener('drop', (event) => handleBoardDrop(event, row, col));
    }
    boardEl.appendChild(cell);
  }
  Object.entries(pendingPlacements).forEach(([key, info]) => {
    const { row, col } = parseCellKey(key);
    const cellIndex = row * BOARD_SIZE + col;
    const cell = boardEl.children[cellIndex];
    if (!cell || cell.classList.contains('occupied')) {
      return;
    }
    const tile = createTile(info.letter, {
      pending: true,
      tileIndex: info.tileIndex,
      cellKey: key,
      draggable: canPlayThisTurn,
      selectedLetter: info.selectedLetter, // For universal tiles
    });
    cell.appendChild(tile);
  });

  const lastWordCells = Array.isArray(wordInfo?.cells)
    ? wordInfo.cells.slice()
    : [];

  if (lastWordCells.length > 1) {
    const sameRow = lastWordCells.every((cell) => cell.row === lastWordCells[0].row);
    if (sameRow) {
      lastWordCells.sort((a, b) => a.col - b.col);
    } else {
      lastWordCells.sort((a, b) => a.row - b.row);
    }
  }

  let lastBadgeCellIndex = null;
  if (lastWordCells.length) {
    const sameRow = lastWordCells.every((cell) => cell.row === lastWordCells[0].row);
    if (sameRow) {
      const maxCol = Math.max(...lastWordCells.map((cell) => cell.col));
      const target = lastWordCells.find((cell) => cell.col === maxCol);
      if (target) {
            lastBadgeCellIndex = target.row * BOARD_SIZE + target.col;
      }
    } else {
      const maxRow = Math.max(...lastWordCells.map((cell) => cell.row));
      const target = lastWordCells.find((cell) => cell.row === maxRow);
      if (target) {
        lastBadgeCellIndex = target.row * BOARD_SIZE + target.col;
      }
    }
  }

  if (animateWord && lastWordCells.length) {
    lastWordCells.forEach((entry, idx) => {
      const cellIndex = entry.row * BOARD_SIZE + entry.col;
      const cell = boardEl.children[cellIndex];
      if (!cell) {
        return;
      }
      cell.classList.add('word-animate');
      cell.style.setProperty('--word-delay', `${idx * 60}ms`);
    });
  }

  const wordScore = wordInfo?.score;
  if (
    wordScore !== undefined &&
    wordScore !== null &&
    lastWordCells.length &&
    lastBadgeCellIndex !== null
  ) {
    const cell = boardEl.children[lastBadgeCellIndex];
    if (cell) {
      const existingBadge = cell.querySelector('.score-badge');
      if (existingBadge) {
        existingBadge.remove();
      }
      const badge = document.createElement('div');
      badge.className = 'score-badge';
      badge.textContent = String(wordScore);
      if (!animateWord) {
        badge.classList.add('score-badge-static');
      }
      cell.appendChild(badge);
    }
  }

  // Display preview score badge (red circle) for pending placements
  if (previewScoreData?.ok && previewScoreData.score > 0 && previewScoreData.badgePosition) {
    const { row, col } = previewScoreData.badgePosition;
    const previewBadgeCellIndex = row * BOARD_SIZE + col;
    const cell = boardEl.children[previewBadgeCellIndex];
    if (cell) {
      // Remove any existing preview badge
      const existingPreview = cell.querySelector('.score-badge-preview');
      if (existingPreview) {
        existingPreview.remove();
      }
      // Only show preview if there's no blue badge (i.e., move hasn't been played yet)
      const hasScoreBadge = cell.querySelector('.score-badge');
      if (!hasScoreBadge) {
        const previewBadge = document.createElement('div');
        previewBadge.className = 'score-badge-preview';
        previewBadge.textContent = String(previewScoreData.score);
        cell.appendChild(previewBadge);
      }
    }
  }
}

function renderRack(rack) {
  rackEl.innerHTML = '';
  if (!rack || !Array.isArray(rack)) {
    return;
  }
  const usedIndices = new Set(
    Object.values(pendingPlacements).map((entry) => entry.tileIndex)
  );
  rack.forEach((letter, idx) => {
    if (usedIndices.has(idx)) {
      return;
    }
    const tile = createTile(letter, { tileIndex: idx, draggable: canPlayThisTurn });
    rackEl.appendChild(tile);
  });
}

function renderScoreboard(players) {
  scoreboardEl.innerHTML = '';
  const currentId = lastState?.currentPlayerId;
  players.forEach((player) => {
    const item = document.createElement('li');
    item.className = 'score-item';
    if (player.id === playerId) {
      item.classList.add('me');
    }
    if (player.id === currentId) {
      item.classList.add('turn');
    }
    const nameSpan = document.createElement('span');
    nameSpan.textContent = player.name;
    const scoreSpan = document.createElement('span');
    scoreSpan.textContent = `${player.score} pts`;
    item.appendChild(nameSpan);
    item.appendChild(scoreSpan);
    scoreboardEl.appendChild(item);
  });
}

function renderRecentMoves(moves) {
  movesEl.innerHTML = '';
  moves
    .slice()
    .reverse()
    .forEach((move) => {
      const item = document.createElement('li');
      const wordsSummary = move.words
        ?.map((entry) => `${entry.word} (+${entry.points})`)
        .join(', ');
      const wordsLine = wordsSummary || 'No words scored';
      const when = new Date(move.timestamp * 1000).toLocaleTimeString();
      item.textContent = `${move.playerName} - ${wordsLine} at ${when}`;
      movesEl.appendChild(item);
    });
}

function purgeInvalidPending(board) {
  Object.keys(pendingPlacements).forEach((key) => {
    const { row, col } = parseCellKey(key);
    if (board[row]?.[col]) {
      delete pendingPlacements[key];
    }
  });
}

function handleBoardDragOver(event) {
  if (!canPlayThisTurn) {
    return;
  }
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
}

function handleBoardDragEnter(event, row, col) {
  if (!canPlayThisTurn) {
    return;
  }
  event.preventDefault();

  // Check if this cell can accept a tile
  if (isCellAvailable(row, col, null)) {
    event.target.classList.add('drag-hover');
  }
}

function handleBoardDragLeave(event, row, col) {
  if (!canPlayThisTurn) {
    return;
  }
  event.preventDefault();
  event.target.classList.remove('drag-hover');
}

function handleBoardDrop(event, row, col) {
  if (!canPlayThisTurn) {
    handleInvalidPlacement('Wait for your turn.');
    return;
  }
  event.preventDefault();

  // Remove hover effect
  event.target.classList.remove('drag-hover');

  const payload = parseDragPayload(event.dataTransfer);
  if (!payload) {
    return;
  }
  placeTileFromPayload(payload, row, col);
}

function placeTileFromPayload(payload, row, col) {
  if (!payload) {
    return false;
  }

  if (!canPlayThisTurn) {
    handleInvalidPlacement('Wait for your turn.');
    return false;
  }

  let originalEntry = null;
  let originalKey = null;
  if (payload.source === 'board') {
    originalKey = payload.cellKey;
    originalEntry = pendingPlacements[originalKey];
    if (!originalEntry) {
      return false;
    }
    delete pendingPlacements[originalKey];
  }

  const resolved = resolveTargetCell(row, col, payload);
  if (!resolved) {
    if (payload.source === 'board' && originalEntry) {
      pendingPlacements[originalKey] = originalEntry;
      redraw();
    }
    return false;
  }

  row = resolved.row;
  col = resolved.col;
  const key = makeCellKey(row, col);

  if (payload.source === 'rack') {
    if (pendingPlacements[key]) {
      handleInvalidPlacement('You already have a tile there.');
      return false;
    }
    
    // If this is a universal tile, show letter picker
    if (payload.letter === '*') {
      showLetterPicker(row, col, payload.tileIndex);
      return true;
    }
    
    pendingPlacements[key] = {
      letter: payload.letter,
      tileIndex: payload.tileIndex,
    };
    redraw();
    fetchPreviewScore();
    return true;
  }

  if (payload.source === 'board') {
    if (originalKey === key) {
      pendingPlacements[key] = originalEntry;
      redraw();
      fetchPreviewScore();
      return true;
    }
    if (pendingPlacements[key]) {
      handleInvalidPlacement('You already have a tile there.');
      pendingPlacements[originalKey] = originalEntry;
      redraw();
      return false;
    }
    pendingPlacements[key] = originalEntry;
    redraw();
    fetchPreviewScore();
    return true;
  }

  return false;
}

function removePendingPlacement(cellKey) {
  const existing = pendingPlacements[cellKey];
  if (!existing) {
    return;
  }
  delete pendingPlacements[cellKey];
  // Also clear universal tile selection for this position
  if (universalTileSelections[cellKey]) {
    delete universalTileSelections[cellKey];
  }
  redraw();
  fetchPreviewScore();
}

function returnTileToRack(payload) {
  if (!payload || payload.source !== 'board' || !payload.cellKey) {
    return;
  }
  if (!canPlayThisTurn) {
    handleInvalidPlacement('Wait for your turn.');
    return;
  }
  if (pendingPlacements[payload.cellKey]) {
    delete pendingPlacements[payload.cellKey];
    // Also clear universal tile selection for this position
    if (universalTileSelections[payload.cellKey]) {
      delete universalTileSelections[payload.cellKey];
    }
    redraw();
  }
}

function handleInvalidPlacement(message) {
  if (message) {
    updateStatus(message, true);
  }
  triggerTileShake(currentDragTile);
}

function triggerTileShake(tile) {
  if (!tile) {
    return;
  }
  tile.classList.remove('shake');
  // Force reflow so the animation will replay even if already active.
  void tile.offsetWidth;
  tile.classList.add('shake');
}

function parseDragPayload(dataTransfer) {
  if (!dataTransfer) {
    return null;
  }
  const json = dataTransfer.getData('application/json') || dataTransfer.getData('text/plain');
  if (!json) {
    return null;
  }
  try {
    const payload = JSON.parse(json);
    return payload;
  } catch (error) {
    return null;
  }
}

function handleTileTouchStart(event, tile, payload) {
  if (!payload || tile.classList.contains('locked') || !canPlayThisTurn) {
    return;
  }
  // Ignore additional fingers if a drag is already in progress.
  if (touchDragState) {
    return;
  }
  // Only handle single-finger gestures; let the browser handle multi-touch (pinch/zoom).
  if (event.touches && event.touches.length > 1) {
    return;
  }
  const touch = event.touches && event.touches[0];
  if (!touch) {
    return;
  }
  event.preventDefault();
  touchPrimaryId = touch.identifier;
  currentDragTile = tile;
  tile.classList.remove('shake');

  // Add pickup animation to the original tile (both rack and board)
  tile.classList.add('picking-up');

  // Store starting position to detect minimum drag distance
  touchStartPosition = { x: touch.clientX, y: touch.clientY };
  touchLatestPoint = { x: touch.clientX, y: touch.clientY };
  touchLastHoverKey = null;

  const shadow = tile.cloneNode(true);
  shadow.classList.add('drag-shadow');
  shadow.style.width = `${tile.offsetWidth}px`;
  shadow.style.height = `${tile.offsetHeight}px`;
  shadow.style.willChange = 'left, top';
  shadow.dataset.x = String(touch.clientX);
  shadow.dataset.y = String(touch.clientY);

  // Add picking-up animation to the shadow as well
  shadow.classList.add('picking-up');

  document.body.appendChild(shadow);
  updateTouchShadowPosition(shadow, touch.clientX, touch.clientY);

  touchDragState = { tile, payload, shadow, hasMoved: false };

  document.addEventListener('touchmove', handleTileTouchMove, { passive: false });
  document.addEventListener('touchend', handleTileTouchEnd, { passive: false });
  document.addEventListener('touchcancel', handleTileTouchCancel, { passive: false });
}

// Find the touch we started with from a TouchList; falls back to first touch.
function findTrackedTouch(touchList) {
  if (!touchList || touchList.length === 0) return null;
  if (touchPrimaryId != null) {
    for (let i = 0; i < touchList.length; i += 1) {
      if (touchList[i].identifier === touchPrimaryId) return touchList[i];
    }
  }
  return touchList[0];
}

function startTouchAutoScrollLoop() {
  if (touchAutoScrollRaf != null) return;
  const step = () => {
    touchAutoScrollRaf = null;
    if (!touchDragState) return;
    const { x: vx, y: vy } = touchAutoScrollVec;
    if (vx !== 0 || vy !== 0) {
      window.scrollBy(vx, vy);
      // After scrolling, refresh shadow + hover at the latest known point so the
      // drop target keeps pace with the viewport.
      if (touchLatestPoint && touchDragState && touchDragState.shadow) {
        updateTouchShadowPosition(touchDragState.shadow, touchLatestPoint.x, touchLatestPoint.y);
        if (touchDragState.hasMoved) {
          updateTouchHoverThrottled(touchLatestPoint);
        }
      }
      touchAutoScrollRaf = requestAnimationFrame(step);
    }
  };
  touchAutoScrollRaf = requestAnimationFrame(step);
}

function stopTouchAutoScrollLoop() {
  if (touchAutoScrollRaf != null) {
    cancelAnimationFrame(touchAutoScrollRaf);
    touchAutoScrollRaf = null;
  }
  touchAutoScrollVec = { x: 0, y: 0 };
}

function updateTouchAutoScroll(x, y) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let vx = 0;
  let vy = 0;
  if (y < TOUCH_EDGE_AUTOSCROLL_PX) {
    const intensity = (TOUCH_EDGE_AUTOSCROLL_PX - y) / TOUCH_EDGE_AUTOSCROLL_PX;
    vy = -Math.ceil(TOUCH_EDGE_AUTOSCROLL_SPEED * Math.max(0, Math.min(1, intensity)));
  } else if (y > vh - TOUCH_EDGE_AUTOSCROLL_PX) {
    const intensity = (y - (vh - TOUCH_EDGE_AUTOSCROLL_PX)) / TOUCH_EDGE_AUTOSCROLL_PX;
    vy = Math.ceil(TOUCH_EDGE_AUTOSCROLL_SPEED * Math.max(0, Math.min(1, intensity)));
  }
  if (x < TOUCH_EDGE_AUTOSCROLL_PX) {
    const intensity = (TOUCH_EDGE_AUTOSCROLL_PX - x) / TOUCH_EDGE_AUTOSCROLL_PX;
    vx = -Math.ceil(TOUCH_EDGE_AUTOSCROLL_SPEED * Math.max(0, Math.min(1, intensity)));
  } else if (x > vw - TOUCH_EDGE_AUTOSCROLL_PX) {
    const intensity = (x - (vw - TOUCH_EDGE_AUTOSCROLL_PX)) / TOUCH_EDGE_AUTOSCROLL_PX;
    vx = Math.ceil(TOUCH_EDGE_AUTOSCROLL_SPEED * Math.max(0, Math.min(1, intensity)));
  }
  touchAutoScrollVec = { x: vx, y: vy };
  if (vx !== 0 || vy !== 0) {
    startTouchAutoScrollLoop();
  } else {
    stopTouchAutoScrollLoop();
  }
}

function updateTouchHoverThrottled(point) {
  // Find the cell key under the finger using elementFromPoint, fall back to geometry.
  let nextKey = null;
  let dropResult = null;
  const el = document.elementFromPoint(point.x, point.y);
  if (el) {
    const cell = el.closest && el.closest('.cell');
    if (cell && cell.parentElement === boardEl) {
      const r = parseInt(cell.dataset.row, 10);
      const c = parseInt(cell.dataset.col, 10);
      if (Number.isFinite(r) && Number.isFinite(c)) {
        dropResult = { row: r, col: c };
      }
    }
  }
  if (!dropResult) {
    dropResult = locateBoardDrop({ clientX: point.x, clientY: point.y }, null);
  }
  if (dropResult) {
    nextKey = makeCellKey(dropResult.row, dropResult.col);
  }
  if (nextKey === touchLastHoverKey) return;
  // Clear previous hover
  if (touchLastHoverKey != null) {
    const { row: pr, col: pc } = parseCellKey(touchLastHoverKey);
    const prevIdx = pr * BOARD_SIZE + pc;
    const prevCell = boardEl.children[prevIdx];
    if (prevCell) prevCell.classList.remove('drag-hover');
  }
  touchLastHoverKey = nextKey;
  if (dropResult && isCellAvailable(dropResult.row, dropResult.col)) {
    const idx = dropResult.row * BOARD_SIZE + dropResult.col;
    const cell = boardEl.children[idx];
    if (cell) cell.classList.add('drag-hover');
  }
}

function handleTileTouchMove(event) {
  const state = touchDragState;
  if (!state) {
    return;
  }
  const touch = findTrackedTouch(event.touches);
  if (!touch) {
    return;
  }
  event.preventDefault();

  // Check if we've moved enough to consider this a drag
  if (!state.hasMoved && touchStartPosition) {
    const dx = touch.clientX - touchStartPosition.x;
    const dy = touch.clientY - touchStartPosition.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance > MIN_DRAG_DISTANCE) {
      state.hasMoved = true;
    }
  }

  // Stash the latest touch point so rAF / auto-scroll can read it.
  touchLatestPoint = { x: touch.clientX, y: touch.clientY };
  state.shadow.dataset.x = String(touch.clientX);
  state.shadow.dataset.y = String(touch.clientY);

  // Trigger edge auto-scroll based on distance from viewport edges.
  updateTouchAutoScroll(touch.clientX, touch.clientY);

  // rAF-throttle the actual DOM updates (shadow position + hover) — avoids jank.
  if (touchMoveRaf == null) {
    touchMoveRaf = requestAnimationFrame(() => {
      touchMoveRaf = null;
      const s = touchDragState;
      const p = touchLatestPoint;
      if (!s || !p) return;
      updateTouchShadowPosition(s.shadow, p.x, p.y);
      if (s.hasMoved) {
        updateTouchHoverThrottled(p);
      }
    });
  }
}

function handleTileTouchEnd(event) {
  const state = touchDragState;
  if (!state) {
    return;
  }
  const touch = findTrackedTouch(event.changedTouches);
  // Only consume the end of the tracked finger; let other fingers behave normally.
  if (touch && touchPrimaryId != null && touch.identifier !== touchPrimaryId) {
    return;
  }
  event.preventDefault();
  const payload = state.payload;
  const tile = state.tile;
  const shadow = state.shadow;
  const hasMoved = state.hasMoved;
  
  // Remove picking-up animation and point visibility class
  if (tile) {
    tile.classList.remove('picking-up');
    tile.classList.remove('show-points');
  }
  
  // Clean up before processing drop
  cleanupTouchDrag();
  touchStartPosition = null;
  
  if (!touch) {
    currentDragTile = null;
    return;
  }
  
  // If we haven't moved enough, treat it as a tap, not a drag
  if (!hasMoved) {
    currentDragTile = null;
    return;
  }
  
  const target = document.elementFromPoint(touch.clientX, touch.clientY);
  currentDragTile = tile;
  
  // More lenient drop processing for mobile
  const dropSuccess = processTouchDropTarget(target, payload, touch, shadow);
  if (!dropSuccess) {
    // Don't show error message for failed drops on mobile to avoid annoyance
    // Only show error if it's clearly a user mistake
    const rackTarget = target?.closest && target.closest('#rack');
    if (!rackTarget) {
      const boardTarget = target?.closest && target.closest('#board');
      if (!boardTarget) {
        handleInvalidPlacement('Place tiles on the board or rack.');
      }
    }
  }
  currentDragTile = null;
}

function handleTileTouchCancel() {
  // Remove picking-up animation and point visibility from current tile
  if (currentDragTile) {
    currentDragTile.classList.remove('picking-up');
    currentDragTile.classList.remove('show-points');
  }
  cleanupTouchDrag();
  touchStartPosition = null;
  currentDragTile = null;
}

// Legacy helper retained for any external callers; the new path uses
// updateTouchHoverThrottled which is far cheaper.
function updateTouchHover(touch) {
  updateTouchHoverThrottled({ x: touch.clientX, y: touch.clientY });
}

function cleanupTouchDrag() {
  const state = touchDragState;
  if (state?.shadow) {
    // Remove shadow element safely
    try {
      if (state.shadow.parentNode) {
        state.shadow.parentNode.removeChild(state.shadow);
      }
    } catch (e) {
      console.warn('Failed to remove shadow element:', e);
    }
  }

  // Remove all ghost shadows that might be left over
  const ghostShadows = document.querySelectorAll('.drag-shadow');
  ghostShadows.forEach(ghost => {
    try {
      if (ghost.parentNode) {
        ghost.parentNode.removeChild(ghost);
      }
    } catch (e) {
      console.warn('Failed to remove ghost shadow:', e);
    }
  });

  // Clear all hover states
  document.querySelectorAll('.cell.drag-hover').forEach(cell => {
    cell.classList.remove('drag-hover');
  });

  // Cancel any pending throttled work and auto-scroll loop.
  if (touchMoveRaf != null) {
    cancelAnimationFrame(touchMoveRaf);
    touchMoveRaf = null;
  }
  stopTouchAutoScrollLoop();
  touchPrimaryId = null;
  touchLatestPoint = null;
  touchLastHoverKey = null;

  document.removeEventListener('touchmove', handleTileTouchMove);
  document.removeEventListener('touchend', handleTileTouchEnd);
  document.removeEventListener('touchcancel', handleTileTouchCancel);
  touchDragState = null;
}

function updateTouchShadowPosition(shadow, x, y) {
  if (!shadow) {
    return;
  }
  shadow.style.left = `${x}px`;
  shadow.style.top = `${y}px`;
}

function processTouchDropTarget(target, payload, touch, shadow) {
  if (!payload) {
    return false;
  }
  if (payload.source === 'board') {
    const rackTarget = target?.closest && target.closest('#rack');
    if (rackTarget) {
      returnTileToRack(payload);
      return true;
    }
  }

  const dropResult = locateBoardDrop(touch, shadow);
  if (dropResult) {
    const placed = placeTileFromPayload(payload, dropResult.row, dropResult.col);
    if (!placed && payload.source === 'board') {
      return true;
    }
    if (!placed && payload.source === 'rack') {
      return true;
    }
    return placed;
  }

  if (payload.source === 'board') {
    returnTileToRack(payload);
    return true;
  }

  return false;
}

function locateBoardDrop(touch, shadow) {
  const x = touch?.clientX ?? (shadow ? Number(shadow.dataset.x) : NaN);
  const y = touch?.clientY ?? (shadow ? Number(shadow.dataset.y) : NaN);
  if (x == null || y == null || isNaN(x) || isNaN(y)) {
    return null;
  }

  // Preferred path: ask the browser which element is at this point. This is
  // robust to grid gaps, padding, and dynamic cell sizes set by JS.
  const elAtPoint = document.elementFromPoint(x, y);
  if (elAtPoint) {
    const cell = elAtPoint.closest && elAtPoint.closest('.cell');
    if (cell && cell.parentElement === boardEl) {
      const r = parseInt(cell.dataset.row, 10);
      const c = parseInt(cell.dataset.col, 10);
      if (Number.isFinite(r) && Number.isFinite(c)) {
        return { row: r, col: c };
      }
    }
  }

  // Geometric fallback (legacy behavior) — used when the finger is just
  // outside a cell (e.g. between gaps) but still close enough to snap.
  const boardRect = boardEl.getBoundingClientRect();
  const tolerance = 30; // pixels
  if (x < boardRect.left - tolerance || x > boardRect.right + tolerance ||
      y < boardRect.top - tolerance || y > boardRect.bottom + tolerance) {
    return null;
  }

  const cellWidth = boardRect.width / BOARD_SIZE;
  const cellHeight = boardRect.height / BOARD_SIZE;

  // Calculate which cell the touch is in (without clamping first)
  const rawCol = (x - boardRect.left) / cellWidth;
  const rawRow = (y - boardRect.top) / cellHeight;

  // Use floor instead of round for more predictable behavior
  const col = Math.floor(rawCol);
  const row = Math.floor(rawRow);

  // Check bounds
  if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) {
    return null;
  }

  // Calculate distance from cell center
  const centerX = boardRect.left + (col + 0.5) * cellWidth;
  const centerY = boardRect.top + (row + 0.5) * cellHeight;
  const dx = (x - centerX) / cellWidth;
  const dy = (y - centerY) / cellHeight;
  const distance = Math.sqrt(dx * dx + dy * dy);

  // Even more lenient distance check for mobile
  if (distance > TOUCH_SNAP_DISTANCE) {
    return null;
  }

  return { row, col };
}

function resolveTargetCell(row, col, payload) {
  // First check if the exact cell is available
  if (isCellAvailable(row, col, payload)) {
    return { row, col };
  }
  
  // If not, find nearby available cells
  const candidates = [];
  const maxSearchDistance = Math.ceil(TOUCH_SNAP_DISTANCE) + 1;
  
  // Only search nearby cells for better performance
  for (let r = Math.max(0, row - maxSearchDistance); r <= Math.min(BOARD_SIZE - 1, row + maxSearchDistance); r += 1) {
    for (let c = Math.max(0, col - maxSearchDistance); c <= Math.min(BOARD_SIZE - 1, col + maxSearchDistance); c += 1) {
      if (!isCellAvailable(r, c, payload)) {
        continue;
      }
      const dist = Math.hypot(r - row, c - col);
      if (dist <= TOUCH_SNAP_DISTANCE) {
        candidates.push({ row: r, col: c, dist });
      }
    }
  }

  if (!candidates.length) {
    return null;
  }

  // Sort by distance, then by row, then by column
  candidates.sort((a, b) => {
    if (a.dist !== b.dist) {
      return a.dist - b.dist;
    }
    if (a.row !== b.row) {
      return a.row - b.row;
    }
    return a.col - b.col;
  });

  const best = candidates[0];
  return { row: best.row, col: best.col };
}

function isCellAvailable(row, col, payload) {
  if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) {
    return false;
  }
  if (lastState?.board?.[row]?.[col]) {
    return false;
  }
  const key = makeCellKey(row, col);
  if (payload?.source === 'board' && payload.cellKey === key) {
    return true;
  }
  return !pendingPlacements[key];
}

function createTile(letter, options = {}) {
  const tile = document.createElement('div');
  tile.className = 'tile';

  // Handle universal tiles (display selected letter or * if not selected yet)
  const isUniversal = letter === '*';
  if (isUniversal) {
    tile.classList.add('universal');
    // If this is a pending tile with a selected letter, show it
    if (options.pending && options.selectedLetter) {
      tile.textContent = options.selectedLetter;
      tile.dataset.originalLetter = '*';
    } else {
      tile.textContent = '★'; // Show star for unplaced universal tiles
    }
  } else {
    tile.textContent = letter;
  }

  // Add point value element
  const pointValue = TILE_VALUES[letter] || 0;
  const pointElement = document.createElement('div');
  pointElement.className = 'tile-point-value';
  pointElement.textContent = pointValue;
  tile.appendChild(pointElement);
  
  if (options.locked) {
    tile.classList.add('locked', 'on-board');
    tile.draggable = false;
  } else {
    const allowDrag = options.draggable !== false;
    tile.draggable = allowDrag;
    tile.dataset.letter = letter;
    tile.dataset.tileIndex = options.tileIndex != null ? String(options.tileIndex) : '';
    if (!allowDrag) {
      tile.classList.add('disabled');
    } else {
      const buildPayload = () => {
        const payload = {
          source: options.pending ? 'board' : 'rack',
          letter,
          tileIndex: options.tileIndex,
        };
        if (options.pending) {
          payload.cellKey = options.cellKey;
        }
        return payload;
      };
      tile.addEventListener('dragstart', (event) => {
        currentDragTile = tile;
        tile.classList.remove('shake');
        const payload = buildPayload();

        // Clear any existing hover states when starting a new drag
        document.querySelectorAll('.cell.drag-hover').forEach(cell => {
          cell.classList.remove('drag-hover');
        });

        // Don't show point value on original dock tile when dragging mouse
        // The drag operation will handle showing point values appropriately

        // Add pickup animation if dragging from board
        if (payload.source === 'board') {
          tile.classList.add('picking-up');
        }

        event.dataTransfer.effectAllowed = 'move';
        const json = JSON.stringify(payload);
        event.dataTransfer.setData('application/json', json);
        event.dataTransfer.setData('text/plain', json);
      });
      tile.addEventListener('dragend', () => {
        // Remove picking-up animation and point visibility
        tile.classList.remove('picking-up');
        tile.classList.remove('show-points');

        // Clear any hover states when drag ends
        document.querySelectorAll('.cell.drag-hover').forEach(cell => {
          cell.classList.remove('drag-hover');
        });

        currentDragTile = null;
      });
      // Tell the browser this element will own the touch gesture so it doesn't
      // try to scroll/zoom while we're starting a drag. Far more reliable than
      // relying on preventDefault alone across browsers.
      tile.style.touchAction = 'none';
      tile.addEventListener(
        'touchstart',
        (event) => {
          handleTileTouchStart(event, tile, buildPayload());
        },
        { passive: false },
      );
    }
  }

  if (options.pending) {
    tile.classList.add('pending', 'on-board');
    tile.dataset.cellKey = options.cellKey;
  } else if (options.tileIndex != null) {
    tile.dataset.tileIndex = String(options.tileIndex);
  }

  tile.addEventListener('animationend', (event) => {
    if (event.animationName === 'tile-shake') {
      tile.classList.remove('shake');
    } else if (event.animationName === 'tile-pickup') {
      tile.classList.remove('picking-up');
    }
  });
  return tile;
}

function makeCellKey(row, col) {
  return `${row},${col}`;
}

function parseCellKey(key) {
  const [row, col] = key.split(',').map((value) => parseInt(value, 10));
  return { row, col };
}

async function fetchPreviewScore() {
  const placements = Object.entries(pendingPlacements).map(([key, info]) => {
    const { row, col } = parseCellKey(key);
    const placement = { row, col, letter: info.letter };
    // Include selected letter for universal tiles
    if (info.selectedLetter) {
      placement.selectedLetter = info.selectedLetter;
    }
    return placement;
  });
  
  if (!placements.length || !playerId) {
    previewScoreData = null;
    redraw();
    return;
  }
  
  try {
    const response = await fetch('/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, placements }),
    });
    const data = await response.json();
    if (data.ok) {
      previewScoreData = data;
      redraw();
    } else {
      previewScoreData = null;
    }
  } catch (error) {
    console.error('Preview score error:', error);
    previewScoreData = null;
  }
}

async function submitMove() {
  const placements = Object.entries(pendingPlacements).map(([key, info]) => {
    const { row, col } = parseCellKey(key);
    const placement = { row, col, letter: info.letter };
    // Include selected letter for universal tiles
    if (info.selectedLetter) {
      placement.selectedLetter = info.selectedLetter;
    }
    return placement;
  });
  if (!placements.length) {
    updateStatus('Place tiles on the board before submitting.', true);
    return;
  }
  if (!playerId) {
    updateStatus('Join the game to submit moves.', true);
    return;
  }
  if (!canPlayThisTurn) {
    updateStatus('Wait for your turn before submitting.', true);
    return;
  }

  
  try {
    const response = await fetch('/play', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, placements }),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data.error || 'Move rejected');
    }
    
    // Optimistically update the board immediately
    Object.entries(pendingPlacements).forEach(([key, info]) => {
      const { row, col } = parseCellKey(key);
      if (lastState && lastState.board && lastState.board[row]) {
        // For universal tiles, place the selected letter on the board
        const letterToPlace = info.selectedLetter || info.letter;
        lastState.board[row][col] = letterToPlace;
      }
    });
    
    pendingPlacements = {};
    universalTileSelections = {};
    previewScoreData = null;
    shuffledRack = null; // Clear shuffle since we'll get new tiles
    redraw(); // Redraw immediately with optimistic update
    updateStatus(`Move accepted! Scored ${data.score} points.`, false);
    fetchState(); // Fetch in background to sync and get new rack
  } catch (error) {
    console.error(error);
    updateStatus(error.message || 'Move rejected. Check your placement.', true);
  }
}

function shuffleRack() {
  console.log('shuffleRack called', { lastState, canPlayThisTurn });
  
  if (!lastState || !lastState.yourRack || !Array.isArray(lastState.yourRack)) {
    console.log('No valid rack state');
    updateStatus('No tiles to shuffle.', true);
    return;
  }
  
  if (!canPlayThisTurn) {
    console.log('Not player turn');
    updateStatus('Wait for your turn before shuffling.', true);
    return;
  }
  
  // Get the current rack
  const rack = lastState.yourRack;
  console.log('Current rack:', rack);
  
  if (rack.length === 0) {
    console.log('Rack is empty');
    updateStatus('No tiles to shuffle.', true);
    return;
  }
  
  // Create a shuffled copy using Fisher-Yates algorithm
  const shuffled = [...rack];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  
  console.log('Shuffled rack:', shuffled);
  
  // Store the shuffled rack so it persists across state updates
  shuffledRack = shuffled;
  
  // Update the rack in lastState
  lastState.yourRack = shuffled;
  
  // Re-render the rack with animation
  rackEl.classList.add('shuffling');
  redraw();
  
  // Remove the shuffling class after animation
  setTimeout(() => {
    rackEl.classList.remove('shuffling');
  }, 300);
  
  updateStatus('Rack shuffled!', false);
}

async function passTurn() {
  if (!playerId) {
    updateStatus('Join the game to pass your turn.', true);
    return;
  }

  if (!canPlayThisTurn) {
    updateStatus('Wait for your turn before passing.', true);
    return;
  }

  // Clear any pending placements before passing
  pendingPlacements = {};
  universalTileSelections = {};
  previewScoreData = null;
  redraw();

  try {
    const response = await fetch('/pass', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId }),
    });

    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data.error || 'Failed to pass turn');
    }

    updateStatus(data.message || 'Turn passed successfully!', false);
    fetchState(); // Refresh state to get updated turn info
  } catch (error) {
    console.error(error);
    updateStatus(error.message || 'Failed to pass turn.', true);
  }
}

function updateStatus(message, isError) {
  statusMessageEl.textContent = message || '';
  statusMessageEl.classList.toggle('error', Boolean(isError));
  statusMessageEl.classList.toggle('success', Boolean(message && !isError));
  delete statusMessageEl.dataset.auto;
}

function showJoinOverlay() {
  joinOverlayEl.classList.remove('hidden');
  appShellEl.classList.add('blurred');
  playerNameInput.focus();
}

function hideJoinOverlay() {
  joinOverlayEl.classList.add('hidden');
  appShellEl.classList.remove('blurred');
  // Clear any join errors when hiding the overlay
  joinErrorEl.textContent = '';
  joinErrorEl.classList.add('hidden');
}

function positionDropdownOnMobile() {
  const buttonRect = dangerMenuBtn.getBoundingClientRect();
  const dropdown = dangerMenu;
  const viewportHeight = window.innerHeight;
  const viewportWidth = window.innerWidth;

  // Reset any previously set positioning
  dropdown.style.top = '';
  dropdown.style.bottom = '';
  dropdown.style.left = '';
  dropdown.style.right = '';

  // Use fixed dimensions based on CSS for consistency
  const dropdownHeight = 120; // Approximate height based on 2 items
  const dropdownWidth = 180; // Minimum width from CSS

  // Calculate horizontal position
  let left = buttonRect.left;
  let right = 'auto';

  // Since settings button is now on the left, adjust positioning for all screen sizes
  if (window.innerWidth <= 640) {
    // On mobile, align left edge with button left edge (settings is on left)
    left = buttonRect.left;
    right = 'auto';

    // Only adjust if it would go off the right edge
    if (left + dropdownWidth > viewportWidth) {
      // Shift left to keep it within viewport
      left = Math.max(8, viewportWidth - dropdownWidth - 8); // 8px margin from edge
      right = 'auto';
    }
  } else {
    // Desktop behavior - since button is on left, prefer left alignment
    // But if dropdown would go off the right edge, align it to the right
    if (left + dropdownWidth > viewportWidth) {
      right = 8; // 8px margin from right edge
      left = 'auto';
    }

    // Also ensure it doesn't go off the left edge
    if (typeof left === 'number' && left < 8) {
      left = 8;
      right = 'auto';
    }
  }

  // Calculate vertical position - try to show below first, then above if needed
  let top = buttonRect.bottom + 8; // 8px gap
  let bottom = 'auto';

  // If dropdown would go off the bottom edge, show it above instead
  if (top + dropdownHeight > viewportHeight) {
    bottom = viewportHeight - buttonRect.top + 8; // 8px gap
    top = 'auto';
  }

  // Apply positioning with !important to override CSS
  dropdown.style.setProperty('position', 'fixed', 'important');
  dropdown.style.setProperty('top', typeof top === 'number' ? `${top}px` : top, 'important');
  dropdown.style.setProperty('bottom', typeof bottom === 'number' ? `${bottom}px` : bottom, 'important');
  dropdown.style.setProperty('left', typeof left === 'number' ? `${left}px` : left, 'important');
  dropdown.style.setProperty('right', typeof right === 'number' ? `${right}px` : right, 'important');
  dropdown.style.setProperty('z-index', '1000', 'important');
}

function toggleFullscreen() {
  document.body.classList.toggle('fullscreen-mode');

  // Optionally, you can also request native fullscreen API
  if (!document.fullscreenElement && document.body.classList.contains('fullscreen-mode')) {
    // Request fullscreen if supported and user wants it
    if (document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(err => {
        console.log('Fullscreen request failed:', err);
      });
    }
  } else if (document.fullscreenElement) {
    // Exit fullscreen if currently in fullscreen
    if (document.exitFullscreen) {
      document.exitFullscreen();
    }
  }
}

// Initialise the app once the document is ready.
document.addEventListener('DOMContentLoaded', init);
