let BOARD_SIZE = 15;
let CENTER_INDEX = Math.floor(BOARD_SIZE / 2);
const STORAGE_KEYS = {
  playerId: 'scrabblePlayerId',
  playerName: 'scrabblePlayerName',
  boardSize: 'scrabbleBoardSize',
  dragMagnifier: 'scrabbleDragMagnifier',
  theme: 'scrabbleTheme',
};
const TOUCH_SNAP_DISTANCE = 3.5;
const MIN_DRAG_DISTANCE = 8; // CSS px; raised to better tolerate finger jitter on taps
const TOUCH_EDGE_AUTOSCROLL_PX = 60; // distance from viewport edge that triggers auto-scroll
const TOUCH_EDGE_AUTOSCROLL_SPEED = 18; // px per animation frame at the edge
const TOUCH_MAGNIFIER_SIZE_PX = 200;
const TOUCH_MAGNIFIER_FINGER_GAP_PX = 20; // space between finger and lens right edge
// Floating tile sits above the finger (not to the left) so edge cells stay reachable.
const TOUCH_DRAG_TILE_GAP_PX = 40; // space between finger tip and bottom edge of floating tile
const TOUCH_DRAG_TILE_OFFSET_Y_PX = 0; // extra lift above the gap (kept for tuning)
const TOUCH_MAGNIFIER_ZOOM_MIN = 2.5;
const TOUCH_MAGNIFIER_ZOOM_MAX = 4;
const TOUCH_BOARD_PROXIMITY_PX = 48; // show lens when finger is near the board
const TOUCH_DRAG_STALL_MS = 700; // force-end if pointer events stop arriving
const TOUCH_DRAG_LISTENER_OPTS = { capture: true, passive: false };
const usePointerDrag =
  typeof window !== 'undefined' &&
  !!window.PointerEvent &&
  'setPointerCapture' in Element.prototype;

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
const boardAreaEl = document.querySelector('.board-area');
const playStageEl = document.querySelector('.play-stage');
const playDockEl = document.querySelector('.play-dock');
const rackWrapperEl = document.querySelector('.rack-wrapper');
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
const exchangeTilesBtn = document.getElementById('exchange-tiles');
const exchangeBarEl = document.getElementById('exchange-bar');
const exchangeConfirmBtn = document.getElementById('exchange-confirm');
const exchangeCancelBtn = document.getElementById('exchange-cancel');
const archiveGameBtn = document.getElementById('archive-game');
const viewArchivesBtn = document.getElementById('view-archives');
const archivesOverlayEl = document.getElementById('archives-overlay');
const archivesListEl = document.getElementById('archives-list');
const archivesEmptyEl = document.getElementById('archives-empty');
const archivesCloseBtn = document.getElementById('archives-close');
const resetBtn = document.getElementById('reset-game');
const clearSaveBtn = document.getElementById('clear-save');
const dangerMenuBtn = document.getElementById('danger-menu-btn');
const dangerMenu = document.getElementById('danger-menu');
const dragMagnifierToggleEl = document.getElementById('drag-magnifier-toggle');
const fullscreenBtn = document.getElementById('fullscreen-toggle');
const lobbyInfoEl = document.getElementById('lobby-info');
const lobbyStatusEl = document.getElementById('lobby-status');
const lobbyPlayerListEl = document.getElementById('lobby-player-list');
const joinSubmitBtn = document.getElementById('join-submit');
const joinTitleEl = document.getElementById('join-title');
const rejoinHintEl = document.getElementById('rejoin-hint');
const joinErrorEl = document.getElementById('join-error');
const invalidWordToastEl = document.getElementById('invalid-word-toast');
const invalidWordToastWordsEl = document.getElementById('invalid-word-toast-words');
const appShellEl = document.querySelector('.app-shell');
const gameOverOverlayEl = document.getElementById('game-over-overlay');
const gameOverReasonEl = document.getElementById('game-over-reason');
const gameOverStandingsEl = document.getElementById('game-over-standings');
const gameOverCloseBtn = document.getElementById('game-over-close');
const gameOverNewBtn = document.getElementById('game-over-new');
const turnToastEl = document.getElementById('turn-toast');
const previewWarningEl = document.getElementById('preview-warning');
const metaHelpBtn = document.getElementById('meta-help-btn');
const themeToggleBtn = document.getElementById('theme-toggle');

let invalidWordToastTimer = null;
let invalidWordToastHideTimer = null;
let invalidWordToastReposition = null;
let invalidWordToastAnimatingUntil = 0;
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
let touchPrimaryId = null; // pointerId or touch.identifier for the active drag
let touchLastActivityAt = 0;
let touchDragWatchdogTimer = null;
let touchAutoScrollLastMoveAt = 0;
let touchMoveRaf = null; // rAF handle for throttled shadow/hover updates
let touchLastHoverKey = null; // last cell key under finger, to avoid redundant DOM ops
let touchAutoScrollRaf = null; // rAF handle for auto-scroll loop
let touchAutoScrollVec = { x: 0, y: 0 };
let touchLatestPoint = null; // {x, y} of the most recent touch position
let touchMagnifierRoot = null;
let touchMagnifierScaler = null;
let canPlayThisTurn = false;
let lastAnimatedMoveTimestamp = null;
let cachedLastWord = { cells: [], score: null, timestamp: null };
let previewScoreData = null;
let shuffledRack = null; // Stores the player's custom shuffled rack order
let universalTileSelections = {}; // Maps cellKey to selected letter for universal tiles
let pendingUniversalTile = null; // {row, col, tileIndex} - Waiting for letter selection
let exchangeMode = false;
let exchangeSelectedIndices = new Set();
let lastKnownTurnPlayerId = null;
let lastGameOverShown = false;
let youAreHost = false;
const PREMIUM_LABELS = {
  tw: 'TW',
  dw: 'DW',
  tl: 'TL',
  dl: 'DL',
  center: '★',
};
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

function getPreferredTheme() {
  const stored = localStorage.getItem(STORAGE_KEYS.theme);
  if (stored === 'dark' || stored === 'light') {
    return stored;
  }
  if (
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  ) {
    return 'dark';
  }
  return 'light';
}

function syncThemeToggleUi(theme) {
  const dark = theme === 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.style.colorScheme = theme;
  if (themeToggleBtn) {
    themeToggleBtn.setAttribute(
      'aria-label',
      dark ? 'Switch to light mode' : 'Switch to dark mode',
    );
    themeToggleBtn.setAttribute(
      'title',
      dark ? 'Switch to light mode' : 'Switch to dark mode',
    );
    themeToggleBtn.setAttribute('aria-pressed', dark ? 'true' : 'false');
  }
}

function setTheme(theme, { animate = false } = {}) {
  const next = theme === 'dark' ? 'dark' : 'light';
  localStorage.setItem(STORAGE_KEYS.theme, next);

  const apply = () => syncThemeToggleUi(next);

  if (
    animate &&
    typeof document.startViewTransition === 'function' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    document.documentElement.classList.add('theme-animating');
    const transition = document.startViewTransition(apply);
    transition.finished.finally(() => {
      document.documentElement.classList.remove('theme-animating');
    });
    return;
  }

  // Fallback: CSS variable transitions on colors/backgrounds
  document.documentElement.classList.add('theme-animating');
  apply();
  window.setTimeout(() => {
    document.documentElement.classList.remove('theme-animating');
  }, 420);
}

function initTheme() {
  syncThemeToggleUi(getPreferredTheme());
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      // Only follow OS when the user has not chosen explicitly.
      const stored = localStorage.getItem(STORAGE_KEYS.theme);
      if (stored === 'dark' || stored === 'light') {
        return;
      }
      setTheme(mq.matches ? 'dark' : 'light', { animate: true });
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
    } else if (typeof mq.addListener === 'function') {
      mq.addListener(onChange);
    }
  }
}

function init() {
  initTheme();
  initLetterPicker();
  ensureInvalidWordToastHost();
  attachEventHandlers();
  if (playerName) {
    playerNameInput.value = playerName;
  }
  
  fetchState().then(async () => {
    if (!lastState) return;

    const gameActive = lastState.gameActive;
    const hasPlayers = lastState.lobbyPlayers && lastState.lobbyPlayers.length > 0;

    if (!lastState.yourRack && lastState.rejoinOpen && (playerId || playerName)) {
      const rejoined = await attemptRejoin();
      if (rejoined) {
        hideGridSizeOverlay();
        hideJoinOverlay();
        if (lastState.boardSize) {
          updateBoardSize(lastState.boardSize);
        }
        return;
      }
    }

    if (playerId && !lastState.yourRack) {
      console.log('Clearing stale playerId');
      playerId = null;
      localStorage.removeItem(STORAGE_KEYS.playerId);
    }

    if (!gameActive && !hasPlayers && !playerId) {
      showGridSizeOverlay();
    } else if (!playerId) {
      hideGridSizeOverlay();
      showJoinOverlay();
    } else {
      hideGridSizeOverlay();
      hideJoinOverlay();
    }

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

  if (exchangeTilesBtn) {
    exchangeTilesBtn.addEventListener('click', () => {
      if (!canPlayThisTurn) {
        updateStatus('Wait for your turn before exchanging.', true);
        return;
      }
      if (lastState && lastState.canExchange === false) {
        updateStatus('Need at least 7 tiles in the bag to exchange.', true);
        return;
      }
      enterExchangeMode();
    });
  }
  if (exchangeConfirmBtn) {
    exchangeConfirmBtn.addEventListener('click', () => confirmExchange());
  }
  if (exchangeCancelBtn) {
    exchangeCancelBtn.addEventListener('click', () => exitExchangeMode());
  }
  if (metaHelpBtn) {
    metaHelpBtn.addEventListener('click', () => {
      updateStatus(
        'Meta points: +1 per 8 points you score. Every 2 meta points grants one universal blank (★, 0 points, any letter). Max one blank at a time. Bingo: +50 for using all 7 tiles.',
        false,
      );
    });
  }

  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
      const next = getPreferredTheme() === 'dark' ? 'light' : 'dark';
      setTheme(next, { animate: true });
    });
  }
  if (gameOverCloseBtn) {
    gameOverCloseBtn.addEventListener('click', () => hideGameOverOverlay());
  }
  if (gameOverNewBtn) {
    gameOverNewBtn.addEventListener('click', async () => {
      hideGameOverOverlay();
      await archiveAndNewGame();
    });
  }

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

  archiveGameBtn.addEventListener('click', async () => {
    dangerMenu.classList.add('hidden');
    await archiveAndNewGame();
  });

  viewArchivesBtn.addEventListener('click', async () => {
    dangerMenu.classList.add('hidden');
    await showArchivesOverlay();
  });

  if (dragMagnifierToggleEl) {
    dragMagnifierToggleEl.checked = isDragMagnifierEnabled();
    dragMagnifierToggleEl.addEventListener('change', () => {
      setDragMagnifierEnabled(dragMagnifierToggleEl.checked);
      if (!dragMagnifierToggleEl.checked) {
        hideTouchMagnifier();
      }
    });
  }

  archivesCloseBtn.addEventListener('click', () => {
    hideArchivesOverlay();
  });

  resetBtn.addEventListener('click', async () => {
    dangerMenu.classList.add('hidden'); // Close dropdown
    if (!confirm('Reset the game? This will start a new game from scratch.')) {
      return;
    }
    try {
      const response = await fetch('/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) {
        throw new Error(data.error || 'Reset failed');
      }
      pendingPlacements = {};
      shuffledRack = null;
      exitExchangeMode();
      playerId = null;
      playerName = '';
      localStorage.removeItem(STORAGE_KEYS.playerId);
      localStorage.removeItem(STORAGE_KEYS.playerName);
      playerNameInput.value = '';
      stopPolling();
      hideJoinOverlay();
      hideGameOverOverlay();
      showGridSizeOverlay();
      startPolling();
      updateStatus('Game reset. Select a grid size to start a new game.', false);
    } catch (error) {
      updateStatus(error.message || 'Reset failed.', true);
    }
  });

  clearSaveBtn.addEventListener('click', async () => {
    dangerMenu.classList.add('hidden'); // Close dropdown
    if (!confirm('⚠️ Clear ALL saved game data?\n\nThis will permanently delete:\n• All player progress\n• Board state\n• Tile positions\n• Move history\n\nThis action CANNOT be undone!')) {
      return;
    }
    try {
      const response = await fetch('/clear-save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerId }),
      });
      const data = await response.json();
      if (response.ok && data.ok) {
        pendingPlacements = {};
        shuffledRack = null;
        exitExchangeMode();
        playerId = null;
        playerName = '';
        localStorage.removeItem(STORAGE_KEYS.playerId);
        localStorage.removeItem(STORAGE_KEYS.playerName);
        playerNameInput.value = '';
        stopPolling();
        hideJoinOverlay();
        hideGameOverOverlay();
        showGridSizeOverlay();
        startPolling();
        updateStatus('Save cleared successfully. Starting fresh!', false);
      } else {
        updateStatus(data.error || 'Failed to clear save file.', true);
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

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      if (!document.body.classList.contains('fullscreen-mode') || !BOARD_SIZE) {
        return;
      }
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => updateBoardSize(BOARD_SIZE), 100);
    });
  }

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

  document.addEventListener('fullscreenchange', syncFullscreenModeFromNative);

  installTouchDragSafetyHandlers();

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

function isDesktopLayout() {
  return window.innerWidth > 1024;
}

const DESKTOP_DOCK_MIN_PX = 280;
const DESKTOP_DOCK_MAX_PX = 460;
/** Share of play-stage width reserved for the controls column. */
const DESKTOP_DOCK_WIDTH_RATIO = 0.38;

function measureBoardConstraints() {
  const isFullscreen = document.body.classList.contains('fullscreen-mode');
  const isMobile = window.innerWidth <= 640;
  const isTablet = window.innerWidth > 640 && window.innerWidth <= 1024;
  const isCompact = isMobile || isTablet;
  const desktop = isDesktopLayout();
  const viewportH = window.visualViewport?.height || window.innerHeight;
  const viewportW = window.visualViewport?.width || window.innerWidth;
  const topBarEl = document.querySelector('.top-bar');
  const mainLayoutEl = document.querySelector('.main-layout');
  const boardSectionEl = document.querySelector('.board-section');
  const headerH = topBarEl ? topBarEl.getBoundingClientRect().height : 0;
  const mainPadY = mainLayoutEl
    ? (parseFloat(getComputedStyle(mainLayoutEl).paddingTop) || 0) +
      (parseFloat(getComputedStyle(mainLayoutEl).paddingBottom) || 0)
    : 0;
  const stageGap = playStageEl
    ? parseFloat(getComputedStyle(playStageEl).gap) || 16
    : 16;

  // Desktop fullscreen: grow board into space freed by hidden chrome.
  // Mobile/tablet fullscreen: same sizing as normal view (only chrome hidden).
  if (isFullscreen && boardAreaEl && !isCompact) {
    const areaRect = boardAreaEl.getBoundingClientRect();
    const safeTop = parseFloat(
      getComputedStyle(document.body).paddingTop || '0',
    );
    const safeBottom = parseFloat(
      getComputedStyle(document.body).paddingBottom || '0',
    );
    const areaPad =
      (parseFloat(getComputedStyle(boardAreaEl).paddingTop) || 0) +
      (parseFloat(getComputedStyle(boardAreaEl).paddingBottom) || 0);

    if (desktop && playDockEl) {
      const dockW = playDockEl.getBoundingClientRect().width;
      const boardHeight = viewportH - safeTop - safeBottom - areaPad - 20;
      return {
        maxWidth: Math.max(100, viewportW - dockW - stageGap - 24),
        maxHeight: Math.max(100, boardHeight),
      };
    }

    const rackHeight = rackWrapperEl
      ? rackWrapperEl.getBoundingClientRect().height
      : 0;
    const gap = 8;
    const boardHeight =
      viewportH - rackHeight - gap - safeTop - safeBottom - areaPad - 16;

    return {
      maxWidth: Math.max(100, Math.min(areaRect.width, viewportW) - 8),
      maxHeight: Math.max(100, boardHeight),
    };
  }

  let maxWidth;
  let maxHeight;

  const layoutWidth = boardAreaEl
    ? boardAreaEl.getBoundingClientRect().width
    : viewportW;

  if (isMobile) {
    maxWidth = Math.max(100, layoutWidth - 8);
    maxHeight = viewportH * 0.72;
  } else if (isTablet) {
    maxWidth = Math.max(100, layoutWidth - 12);
    maxHeight = viewportH * 0.68;
  } else {
    const sectionW = boardSectionEl
      ? boardSectionEl.getBoundingClientRect().width
      : viewportW * 0.65;
    const rackBelowH =
      !desktop && rackWrapperEl
        ? rackWrapperEl.getBoundingClientRect().height
        : 0;
    if (desktop) {
      let dockW = getDesktopDockWidth(
        playStageEl ? playStageEl.clientWidth : sectionW,
      );
      if (playDockEl) {
        const measured = playDockEl.getBoundingClientRect().width;
        if (measured > 0) {
          dockW = measured;
        }
      }
      maxWidth = Math.max(100, sectionW - dockW - stageGap - 20);
    } else {
      maxWidth = Math.max(100, sectionW - stageGap - 12);
    }
    maxHeight = Math.max(
      120,
      viewportH - headerH - mainPadY - rackBelowH - (desktop ? 20 : 48),
    );
  }

  return { maxWidth, maxHeight };
}

function getDesktopDockWidth(stageWidth) {
  const stageW = Math.max(0, stageWidth);
  return Math.max(
    DESKTOP_DOCK_MIN_PX,
    Math.min(DESKTOP_DOCK_MAX_PX, Math.floor(stageW * DESKTOP_DOCK_WIDTH_RATIO)),
  );
}

function updatePlayDockLayout() {
  if (!playStageEl || !playDockEl) {
    return;
  }
  if (!isDesktopLayout()) {
    playStageEl.style.removeProperty('--play-dock-width');
    playStageEl.style.removeProperty('--play-dock-left');
    playDockEl.style.removeProperty('width');
    playDockEl.style.removeProperty('flex');
    return;
  }

  const dockW = getDesktopDockWidth(playStageEl.clientWidth);
  playStageEl.style.setProperty('--play-dock-width', `${dockW}px`);
  playStageEl.style.removeProperty('--play-dock-left');
  playDockEl.style.removeProperty('width');
}

function applyBoardGridSize(cellSizePx) {
  const px = Math.max(14, Math.floor(cellSizePx));
  boardEl.style.gridTemplateColumns = `repeat(${BOARD_SIZE}, ${px}px)`;
  boardEl.style.gridTemplateRows = `repeat(${BOARD_SIZE}, ${px}px)`;
  boardEl.style.width = 'fit-content';
  boardEl.style.height = 'fit-content';
}

function updateBoardSize(size) {
  BOARD_SIZE = size;
  CENTER_INDEX = Math.floor(BOARD_SIZE / 2);

  const isMobile = window.innerWidth <= 640;
  const isTablet = window.innerWidth > 640 && window.innerWidth <= 1024;
  const isFullscreen = document.body.classList.contains('fullscreen-mode');
  if (isDesktopLayout()) {
    updatePlayDockLayout();
  }
  const { maxWidth, maxHeight } = measureBoardConstraints();

  const boardStyle = getComputedStyle(boardEl);
  const paddingX =
    (parseFloat(boardStyle.paddingLeft) || 0) + (parseFloat(boardStyle.paddingRight) || 0);
  const paddingY =
    (parseFloat(boardStyle.paddingTop) || 0) + (parseFloat(boardStyle.paddingBottom) || 0);
  const gap = parseFloat(boardStyle.gap) || 2;
  const gapTotal = gap * Math.max(0, BOARD_SIZE - 1);

  const availableWidthForCells = maxWidth - paddingX - gapTotal;
  const availableHeightForCells = maxHeight - paddingY - gapTotal;

  const cellSizePx = Math.min(
    availableWidthForCells / BOARD_SIZE,
    availableHeightForCells / BOARD_SIZE,
  );

  let minCell = 14;
  let maxCell = 120;
  if (isMobile) {
    minCell = 12;
    maxCell = 48;
  } else if (isTablet) {
    minCell = 16;
    maxCell = 60;
  } else {
    minCell = 18;
    maxCell = isFullscreen ? 120 : 72;
  }

  const clampedPx = Math.max(minCell, Math.min(maxCell, Math.floor(cellSizePx)));
  applyBoardGridSize(clampedPx);

  // Do not set max-height on the board element — it stretches the brown background
  // past the grid while cells stay at the top. Sizing uses maxHeight only for cell math.
  const useFullscreenBoardCap = isFullscreen && !isMobile && !isTablet;
  boardEl.style.maxWidth = useFullscreenBoardCap ? `${maxWidth}px` : '';
  boardEl.style.maxHeight = '';

  regeneratePremiumLayout();

  if (lastState) {
    redraw();
  }

  requestAnimationFrame(() => {
    updatePlayDockLayout();
    requestAnimationFrame(updatePlayDockLayout);
  });
}

function syncFullscreenModeFromNative() {
  if (!document.fullscreenElement && document.body.classList.contains('fullscreen-mode')) {
    document.body.classList.remove('fullscreen-mode');
    if (BOARD_SIZE) {
      updateBoardSize(BOARD_SIZE);
    }
  }
}

function scheduleBoardRelayout() {
  if (!BOARD_SIZE) {
    return;
  }
  requestAnimationFrame(() => {
    updateBoardSize(BOARD_SIZE);
    requestAnimationFrame(() => {
      updateBoardSize(BOARD_SIZE);
      updatePlayDockLayout();
    });
  });
  setTimeout(() => {
    updateBoardSize(BOARD_SIZE);
    updatePlayDockLayout();
  }, 320);
}

async function attemptRejoin() {
  const name = (playerName || playerNameInput.value || '').trim();
  if (!name && !playerId) {
    return false;
  }
  try {
    return await joinGame(name || 'Player', playerId, { silent: true });
  } catch {
    return false;
  }
}

async function joinGame(name, rejoinPlayerId = null, options = {}) {
  const { silent = false } = options;
  try {
    if (!silent) {
      joinErrorEl.textContent = '';
      joinErrorEl.classList.add('hidden');
    }

    const body = { name };
    const idToSend = rejoinPlayerId || playerId;
    if (idToSend) {
      body.playerId = idToSend;
    }

    const response = await fetch('/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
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
    const welcomeMessage = data.rejoined
      ? `Welcome back, ${playerName}!`
      : `Welcome, ${playerName}!`;
    updateStatus(welcomeMessage, false);
    startPolling();
    await fetchState();
    return true;
  } catch (error) {
    console.error(error);
    if (!silent) {
      joinErrorEl.textContent = error.message || 'Failed to join the game. Check the server and try again.';
      joinErrorEl.classList.remove('hidden');
    }
    return false;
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

function formatArchiveDate(timestamp) {
  if (!timestamp) {
    return 'Unknown date';
  }
  return new Date(timestamp * 1000).toLocaleString();
}

function clearSessionAfterGameEnd() {
  playerId = null;
  playerName = localStorage.getItem(STORAGE_KEYS.playerName) || '';
  localStorage.removeItem(STORAGE_KEYS.playerId);
  playerNameInput.value = playerName;
  pendingPlacements = {};
  shuffledRack = null;
  lastGameOverShown = false;
  exitExchangeMode();
  hideGameOverOverlay();
}

function hasActiveGameProgress(state) {
  if (!state) {
    return false;
  }
  const hasPlayers = state.lobbyPlayers && state.lobbyPlayers.length > 0;
  return Boolean(state.gameActive || hasPlayers);
}

async function archiveAndNewGame() {
  const label = window.prompt(
    'Label for this saved game (optional)',
    lastState?.lobbyPlayers?.map((p) => p.name).filter(Boolean).join(' vs ') || '',
  );
  if (label === null) {
    return;
  }

  try {
    const response = await fetch('/archive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: label.trim(), playerId }),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data?.error || 'Failed to save game');
    }

    clearSessionAfterGameEnd();
    stopPolling();
    hideJoinOverlay();
    showGridSizeOverlay();
    startPolling();
    updateStatus(`Saved "${data.label}". Pick a grid size to start a new game.`, false);
  } catch (error) {
    console.error(error);
    updateStatus(error.message || 'Failed to save game.', true);
  }
}

async function showArchivesOverlay() {
  archivesOverlayEl.classList.remove('hidden');
  appShellEl.classList.add('blurred');
  archivesListEl.innerHTML = '';
  archivesEmptyEl.classList.add('hidden');

  try {
    const response = await fetch('/archives');
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data?.error || 'Failed to load archives');
    }

    const archives = data.archives || [];
    if (!archives.length) {
      archivesEmptyEl.classList.remove('hidden');
      return;
    }

    archives.forEach((entry) => {
      const item = document.createElement('li');
      item.className = 'archive-item';

      const info = document.createElement('div');
      info.className = 'archive-item-info';
      const title = document.createElement('div');
      title.className = 'archive-item-title';
      title.textContent = entry.label || 'Archived game';
      const meta = document.createElement('div');
      meta.className = 'archive-item-meta';
      const playerLine = (entry.players || [])
        .map((p) => `${p.name} (${p.score})`)
        .join(' · ');
      meta.textContent = `${formatArchiveDate(entry.archivedAt)} · ${entry.moveCount || 0} moves · ${entry.boardSize}×${entry.boardSize}${playerLine ? ` · ${playerLine}` : ''}`;
      info.appendChild(title);
      info.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'archive-item-actions';

      const resumeBtn = document.createElement('button');
      resumeBtn.type = 'button';
      resumeBtn.className = 'action-btn primary-btn archive-resume-btn';
      resumeBtn.textContent = 'Resume';
      resumeBtn.addEventListener('click', () => resumeArchivedGame(entry));
      actions.appendChild(resumeBtn);

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'action-btn secondary-btn archive-delete-btn';
      deleteBtn.textContent = 'Delete';
      deleteBtn.addEventListener('click', () => deleteArchivedGame(entry));
      actions.appendChild(deleteBtn);

      item.appendChild(info);
      item.appendChild(actions);
      archivesListEl.appendChild(item);
    });
  } catch (error) {
    console.error(error);
    archivesEmptyEl.textContent = error.message || 'Could not load archives.';
    archivesEmptyEl.classList.remove('hidden');
  }
}

async function deleteArchivedGame(entry) {
  if (!entry?.id) {
    return;
  }
  if (!confirm(`Delete saved game "${entry.label || entry.id}"? This cannot be undone.`)) {
    return;
  }
  try {
    const response = await fetch('/archive/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archiveId: entry.id, playerId }),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data?.error || 'Failed to delete');
    }
    updateStatus('Saved game deleted.', false);
    await showArchivesOverlay();
  } catch (error) {
    updateStatus(error.message || 'Failed to delete saved game.', true);
  }
}

function hideArchivesOverlay() {
  archivesOverlayEl.classList.add('hidden');
  appShellEl.classList.remove('blurred');
}

async function resumeArchivedGame(entry) {
  const label = entry?.label || 'saved game';
  let parkCurrent = true;

  if (hasActiveGameProgress(lastState)) {
    const ok = window.confirm(
      `Resume "${label}"?\n\nYour current game will be parked in Saved Games first so you can return to it later.`,
    );
    if (!ok) {
      return;
    }
  } else {
    parkCurrent = false;
  }

  try {
    const response = await fetch('/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archiveId: entry.id, parkCurrent, playerId }),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data?.error || 'Failed to resume game');
    }

    hideArchivesOverlay();
    hideGridSizeOverlay();
    pendingPlacements = {};
    universalTileSelections = {};
    previewScoreData = null;
    shuffledRack = null;

    if (data.boardSize) {
      updateBoardSize(data.boardSize);
    }

    if (playerName && playerName.trim()) {
      await attemptRejoin();
    } else {
      showJoinOverlay();
    }

    await fetchState();
    if (!playerId && lastState?.rejoinOpen) {
      showJoinOverlay();
    } else {
      hideJoinOverlay();
    }

    let message = `Resumed "${data.label}".`;
    if (data.parkedCurrent?.label) {
      message += ` Previous game saved as "${data.parkedCurrent.label}".`;
    }
    updateStatus(message, false);
  } catch (error) {
    console.error(error);
    updateStatus(error.message || 'Failed to resume game.', true);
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
      if (data.rejoinOpen) {
        isFetchingState = false;
        const rejoined = await attemptRejoin();
        isFetchingState = true;
        if (rejoined) {
          return;
        }
      }

      pendingPlacements = {};
      shuffledRack = null;
      playerId = null;
      localStorage.removeItem(STORAGE_KEYS.playerId);
      updateStatus('Session expired. Rejoin with your name to continue.', true);
      playerNameInput.value = playerName || '';

      const gameActive = data.gameActive;
      const hasPlayers = data.lobbyPlayers && data.lobbyPlayers.length > 0;
      if (!gameActive && !hasPlayers) {
        showGridSizeOverlay();
      } else {
        showJoinOverlay();
      }
      lastState = data;
      redraw();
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
  const rejoinOpen = Boolean(state && state.rejoinOpen);
  const players = state && Array.isArray(state.lobbyPlayers)
    ? state.lobbyPlayers
    : state && Array.isArray(state.players)
    ? state.players
    : [];

  if (joinSubmitBtn) {
    joinSubmitBtn.disabled = !joinOpen && !rejoinOpen;
    joinSubmitBtn.textContent = rejoinOpen ? 'Rejoin Game' : 'Join Game';
  }

  if (joinTitleEl) {
    joinTitleEl.textContent = rejoinOpen ? 'Rejoin Scrabble' : 'Join Scrabble';
  }

  if (rejoinHintEl) {
    rejoinHintEl.classList.toggle('hidden', !rejoinOpen);
  }

  if (lobbyStatusEl) {
    let message = 'Connecting to the server…';
    if (state) {
      const names = players
        .map((player) => player && player.name)
        .filter((value) => Boolean(value));
      if (rejoinOpen) {
        if (names.length === 0) {
          message = 'Game in progress.';
        } else {
          const plural = names.length === 1 ? '' : 's';
          message = `Game in progress — tap your name to rejoin (${names.join(', ')}).`;
        }
      } else if (joinOpen) {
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
        if (rejoinOpen) {
          item.classList.add('in-progress', 'rejoinable');
          item.setAttribute('role', 'button');
          item.setAttribute('tabindex', '0');
          item.title = `Continue as ${player.name || 'Player'}`;
        } else if (!joinOpen) {
          item.classList.add('in-progress');
        }
        const name = player.name || 'Player';
        if ((rejoinOpen || !joinOpen) && typeof player.score === 'number') {
          item.textContent = `${name} (${player.score})`;
        } else {
          item.textContent = name;
        }
        if (rejoinOpen && player.id) {
          const rejoinAsPlayer = () => {
            playerNameInput.value = name;
            joinGame(name, player.id);
          };
          item.addEventListener('click', rejoinAsPlayer);
          item.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              rejoinAsPlayer();
            }
          });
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

  canPlayThisTurn = Boolean(
    playerId &&
      currentPlayerId &&
      currentPlayerId === playerId &&
      !lastState.gameOver,
  );
  youAreHost = Boolean(lastState.youAreHost);

  if (
    lastKnownTurnPlayerId &&
    currentPlayerId &&
    lastKnownTurnPlayerId !== currentPlayerId &&
    !lastState.gameOver
  ) {
    if (currentPlayerId === playerId) {
      showTurnToast("It's your turn!");
    } else if (currentPlayerName) {
      showTurnToast(`${currentPlayerName}'s turn`);
    }
  }
  lastKnownTurnPlayerId = currentPlayerId;

  if (!canPlayThisTurn && Object.keys(pendingPlacements).length) {
    pendingPlacements = {};
    universalTileSelections = {};
    previewScoreData = null;
    if (playerId && currentPlayerId && currentPlayerId !== playerId) {
      updateStatus('Your turn ended — pending tiles returned to your rack.', false);
    }
  }

  if (exchangeMode && !canPlayThisTurn) {
    exitExchangeMode();
  }

  const board = lastState.board || [];
  purgeInvalidPending(board);
  renderBoard(board, shouldAnimateWord, wordInfo);
  if (shouldAnimateWord && wordInfo.timestamp) {
    lastAnimatedMoveTimestamp = wordInfo.timestamp;
  }
  if (lastState.yourRack) {
    renderRack(lastState.yourRack);
    const hostTag = youAreHost ? ' · Host' : '';
    const baseMeta = `${lastState.yourName || ''} - ${lastState.yourScore || 0} pts${hostTag}`;
    if (lastState.gameOver) {
      playerMetaEl.textContent = `${baseMeta} - Game over`;
    } else if (canPlayThisTurn) {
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
      universalTilesIndicatorEl.textContent = `${universalTilesAvailable} ★`;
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
  bagInfoEl.textContent = `Tiles remaining: ${lastState.tileBagCount ?? 0}`;

  const canExchange = Boolean(canPlayThisTurn && lastState.canExchange !== false);
  // Keep rack interactive in exchange mode so tiles can be selected.
  rackEl.classList.toggle('disabled', !canPlayThisTurn && !exchangeMode);
  submitMoveBtn.disabled = !canPlayThisTurn || exchangeMode;
  clearMoveBtn.disabled = !canPlayThisTurn || exchangeMode;
  shuffleRackBtn.classList.toggle('disabled', !canPlayThisTurn || exchangeMode);
  shuffleRackBtn.disabled = !canPlayThisTurn || exchangeMode;
  passTurnBtn.classList.toggle('disabled', !canPlayThisTurn || exchangeMode);
  passTurnBtn.disabled = !canPlayThisTurn || exchangeMode;
  if (exchangeTilesBtn) {
    exchangeTilesBtn.disabled = !canExchange && !exchangeMode;
    exchangeTilesBtn.classList.toggle('disabled', !canExchange && !exchangeMode);
    exchangeTilesBtn.classList.toggle('active', exchangeMode);
  }
  updateExchangeConfirmState();

  if (lastState.gameOver) {
    maybeShowGameOver(lastState);
  }

  let autoStatus = '';
  if (lastState.gameOver) {
    autoStatus = 'Game over. Final scores are on the board.';
  } else if (!playerId) {
    autoStatus = 'Join the game to get a rack of tiles.';
  } else if (exchangeMode) {
    autoStatus = 'Exchange mode: select rack tiles, then confirm.';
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
    statusMessageEl.classList.toggle('success', canPlayThisTurn && !lastState.gameOver);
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
      const labelKey = premiumClasses.includes('center')
        ? 'center'
        : premiumClasses.find((cls) => PREMIUM_LABELS[cls]);
      if (labelKey && PREMIUM_LABELS[labelKey]) {
        const label = document.createElement('span');
        label.className = 'premium-label';
        label.textContent = PREMIUM_LABELS[labelKey];
        label.setAttribute('aria-hidden', 'true');
        cell.appendChild(label);
      }
    }

    const tileInfo = resolveBoardTile(board, row, col);
    if (tileInfo) {
      cell.classList.add('occupied');
      const tile = createTile(tileInfo.letter, {
        locked: true,
        blank: tileInfo.blank,
      });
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

  // Sort start → end (left-to-right / top-to-bottom) so the wave and score badge
  // both treat the last cell as the end of the word.
  sortWordCellsReadingOrder(lastWordCells);

  const WORD_WAVE_STAGGER_MS = 60;
  let lastBadgeCellIndex = null;
  if (lastWordCells.length) {
    const endCell = lastWordCells[lastWordCells.length - 1];
    lastBadgeCellIndex = endCell.row * BOARD_SIZE + endCell.col;
  }

  if (animateWord && lastWordCells.length) {
    lastWordCells.forEach((entry, idx) => {
      const cellIndex = entry.row * BOARD_SIZE + entry.col;
      const cell = boardEl.children[cellIndex];
      if (!cell) {
        return;
      }
      cell.classList.add('word-animate');
      cell.style.setProperty('--word-delay', `${idx * WORD_WAVE_STAGGER_MS}ms`);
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
      } else {
        // Pop only after the wave reaches the last letter (end of word).
        const scoreDelayMs = Math.max(
          0,
          (lastWordCells.length - 1) * WORD_WAVE_STAGGER_MS,
        );
        badge.style.setProperty('--score-delay', `${scoreDelayMs}ms`);
      }
      cell.appendChild(badge);
    }
  }

  // Display preview score badge (red circle) for pending placements — at word end
  if (previewScoreData?.ok && previewScoreData.score > 0) {
    const previewPos =
      previewScoreData.badgePosition ||
      pickWordEndFromPreview(previewScoreData);
    if (previewPos) {
      const { row, col } = previewPos;
      const previewBadgeCellIndex = row * BOARD_SIZE + col;
      const cell = boardEl.children[previewBadgeCellIndex];
      if (cell) {
        const existingPreview = cell.querySelector('.score-badge-preview');
        if (existingPreview) {
          existingPreview.remove();
        }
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
}

/** Sort word cells into reading order (horizontal L→R, otherwise T→B). */
function sortWordCellsReadingOrder(cells) {
  if (!Array.isArray(cells) || cells.length < 2) {
    return cells;
  }
  const sameRow = cells.every((cell) => cell.row === cells[0].row);
  if (sameRow) {
    cells.sort((a, b) => a.col - b.col);
  } else {
    cells.sort((a, b) => a.row - b.row || a.col - b.col);
  }
  return cells;
}

/** Prefer the end of the main scored word for the preview badge. */
function pickWordEndFromPreview(preview) {
  const words = Array.isArray(preview?.words) ? preview.words : [];
  if (!words.length) {
    return preview?.badgePosition || null;
  }
  // Prefer the longest word (main play); fall back to first entry.
  const primary = words.reduce((best, entry) => {
    const len = Array.isArray(entry?.positions) ? entry.positions.length : 0;
    const bestLen = Array.isArray(best?.positions) ? best.positions.length : 0;
    return len > bestLen ? entry : best;
  }, words[0]);
  const positions = Array.isArray(primary?.positions)
    ? primary.positions.slice()
    : [];
  if (!positions.length) {
    return preview?.badgePosition || null;
  }
  sortWordCellsReadingOrder(positions);
  const end = positions[positions.length - 1];
  return { row: end.row, col: end.col };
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
    if (usedIndices.has(idx) && !exchangeMode) {
      return;
    }
    const tile = createTile(letter, {
      tileIndex: idx,
      draggable: canPlayThisTurn && !exchangeMode,
    });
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
      let wordsLine = 'No words scored';
      if (move.gameOver) {
        wordsLine = 'Game over';
      } else if (move.pass) {
        wordsLine = 'Passed';
      } else if (move.exchange) {
        wordsLine = `Exchanged ${move.exchangeCount || ''} tile(s)`.trim();
      } else if (move.words?.length) {
        wordsLine = move.words
          .map((entry) => `${entry.word} (+${entry.points})`)
          .join(', ');
        if (move.bingo) {
          wordsLine += ' · Bingo +50';
        }
      } else if (typeof move.score === 'number' && move.score > 0) {
        wordsLine = `+${move.score}`;
      }
      const when = move.timestamp
        ? new Date(move.timestamp * 1000).toLocaleTimeString()
        : '';
      const name = move.playerName || 'Player';
      item.textContent = when ? `${name} - ${wordsLine} at ${when}` : `${name} - ${wordsLine}`;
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

function restoreDragSourceTile(tile) {
  if (!tile) {
    return;
  }
  tile.classList.remove('picking-up', 'show-points', 'dragging-source', 'shake');
  tile.style.opacity = '';
  tile.style.visibility = '';
  tile.style.transform = '';
}

function restoreBoardTileAfterFailedDrop(payload) {
  if (!payload || payload.source !== 'board' || !payload.cellKey) {
    return;
  }
  if (pendingPlacements[payload.cellKey]) {
    return;
  }
  const saved = payload.savedPlacement;
  if (!saved) {
    return;
  }
  pendingPlacements[payload.cellKey] = { ...saved };
  redraw();
}

function normalizeDropPoint(touchOrPoint) {
  if (!touchOrPoint) {
    return null;
  }
  if (touchOrPoint.clientX != null) {
    return { x: touchOrPoint.clientX, y: touchOrPoint.clientY };
  }
  if (touchOrPoint.x != null && touchOrPoint.y != null) {
    return { x: touchOrPoint.x, y: touchOrPoint.y };
  }
  return null;
}

function installTouchDragSafetyHandlers() {
  window.addEventListener('blur', handleTouchDragSafetyInterrupt);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      handleTouchDragSafetyInterrupt();
    }
  });
  window.addEventListener('contextmenu', handleTouchDragSafetyInterrupt);
}

function handleTouchDragSafetyInterrupt() {
  if (!touchDragState) {
    return;
  }
  finishTouchDrag(touchLatestPoint);
}

function dragPointFromEvent(event) {
  if (event?.clientX != null && event?.clientY != null) {
    return { x: event.clientX, y: event.clientY };
  }
  const touch = event?.changedTouches?.[0] || event?.touches?.[0];
  if (touch) {
    return { x: touch.clientX, y: touch.clientY };
  }
  return null;
}

function dragPointerIdFromEvent(event) {
  if (event?.pointerId != null) {
    return event.pointerId;
  }
  const touch = event?.changedTouches?.[0] || event?.touches?.[0];
  return touch?.identifier ?? null;
}

function isTouchIdentifierActive(id, touchList) {
  if (id == null || !touchList) {
    return false;
  }
  for (let i = 0; i < touchList.length; i += 1) {
    if (touchList[i].identifier === id) {
      return true;
    }
  }
  return false;
}

function noteTouchDragActivity() {
  touchLastActivityAt = Date.now();
  touchAutoScrollLastMoveAt = touchLastActivityAt;
}

function attachTouchDragListeners() {
  if (usePointerDrag) {
    window.addEventListener('pointermove', handleTileTouchMove, TOUCH_DRAG_LISTENER_OPTS);
    window.addEventListener('pointerup', handleTileTouchEnd, TOUCH_DRAG_LISTENER_OPTS);
    window.addEventListener('pointercancel', handleTileTouchCancel, TOUCH_DRAG_LISTENER_OPTS);
    return;
  }
  window.addEventListener('touchmove', handleTileTouchMove, TOUCH_DRAG_LISTENER_OPTS);
  window.addEventListener('touchend', handleTileTouchEnd, TOUCH_DRAG_LISTENER_OPTS);
  window.addEventListener('touchcancel', handleTileTouchCancel, TOUCH_DRAG_LISTENER_OPTS);
}

function detachTouchDragListeners() {
  window.removeEventListener('pointermove', handleTileTouchMove, TOUCH_DRAG_LISTENER_OPTS);
  window.removeEventListener('pointerup', handleTileTouchEnd, TOUCH_DRAG_LISTENER_OPTS);
  window.removeEventListener('pointercancel', handleTileTouchCancel, TOUCH_DRAG_LISTENER_OPTS);
  window.removeEventListener('touchmove', handleTileTouchMove, TOUCH_DRAG_LISTENER_OPTS);
  window.removeEventListener('touchend', handleTileTouchEnd, TOUCH_DRAG_LISTENER_OPTS);
  window.removeEventListener('touchcancel', handleTileTouchCancel, TOUCH_DRAG_LISTENER_OPTS);
}

function releaseTouchDragCapture(tile, pointerId) {
  if (!tile?.releasePointerCapture || pointerId == null) {
    return;
  }
  try {
    if (!tile.hasPointerCapture || tile.hasPointerCapture(pointerId)) {
      tile.releasePointerCapture(pointerId);
    }
  } catch (_err) {
    // Capture may already be released if the browser took over the gesture.
  }
}

function startTouchDragWatchdog() {
  stopTouchDragWatchdog();
  if (!usePointerDrag) {
    return;
  }
  touchDragWatchdogTimer = window.setInterval(() => {
    const state = touchDragState;
    if (!state) {
      stopTouchDragWatchdog();
      return;
    }
    if (touchPrimaryId == null || !state.tile?.hasPointerCapture) {
      return;
    }
    if (state.tile.hasPointerCapture(touchPrimaryId)) {
      return;
    }
    if (Date.now() - touchLastActivityAt < TOUCH_DRAG_STALL_MS) {
      return;
    }
    finishTouchDrag(touchLatestPoint);
  }, 200);
}

function stopTouchDragWatchdog() {
  if (touchDragWatchdogTimer != null) {
    window.clearInterval(touchDragWatchdogTimer);
    touchDragWatchdogTimer = null;
  }
}

function handleTileTouchStart(event, tile, payload) {
  if (!payload || tile.classList.contains('locked') || !canPlayThisTurn) {
    return;
  }
  // Ignore additional fingers if a drag is already in progress.
  if (touchDragState) {
    cleanupTouchDrag();
  }
  // Only handle single-finger gestures; let the browser handle multi-touch (pinch/zoom).
  if (event.touches && event.touches.length > 1) {
    return;
  }
  const point = dragPointFromEvent(event);
  if (!point) {
    return;
  }
  event.preventDefault();
  touchPrimaryId = dragPointerIdFromEvent(event);
  currentDragTile = tile;
  tile.classList.remove('shake');

  if (usePointerDrag && touchPrimaryId != null && tile.setPointerCapture) {
    try {
      tile.setPointerCapture(touchPrimaryId);
    } catch (_err) {
      // Continue without capture; window-level listeners still handle the drag.
    }
  }

  document.body.classList.add('touch-drag-active');

  // Hide the source tile; the shadow is the only visible copy while dragging
  tile.classList.add('dragging-source');

  // Store starting position to detect minimum drag distance
  touchStartPosition = { ...point };
  touchLatestPoint = { ...point };
  touchLastHoverKey = null;
  noteTouchDragActivity();

  const shadow = tile.cloneNode(true);
  shadow.classList.add('drag-shadow');
  shadow.classList.remove('picking-up', 'shake', 'dragging-source');
  shadow.style.width = `${tile.offsetWidth}px`;
  shadow.style.height = `${tile.offsetHeight}px`;
  shadow.style.willChange = 'left, top, transform';
  shadow.style.margin = '0';
  shadow.dataset.x = String(point.x);
  shadow.dataset.y = String(point.y);

  document.body.appendChild(shadow);
  updateTouchShadowPosition(shadow, point.x, point.y);

  const dragPayload = { ...payload };
  if (payload.source === 'board' && payload.cellKey) {
    const existing = pendingPlacements[payload.cellKey];
    if (existing) {
      dragPayload.savedPlacement = { ...existing };
    }
  }

  touchDragState = { tile, payload: dragPayload, shadow, hasMoved: false };

  attachTouchDragListeners();
  startTouchDragWatchdog();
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
    if (Date.now() - touchAutoScrollLastMoveAt > 140) {
      stopTouchAutoScrollLoop();
      return;
    }
    const { x: vx, y: vy } = touchAutoScrollVec;
    if (vx !== 0 || vy !== 0) {
      window.scrollBy(vx, vy);
      // After scrolling, refresh shadow + hover at the latest known point so the
      // drop target keeps pace with the viewport.
      if (touchLatestPoint && touchDragState && touchDragState.shadow) {
        updateTouchShadowPosition(
          touchDragState.shadow,
          touchLatestPoint.x,
          touchLatestPoint.y,
        );
        if (touchDragState.hasMoved) {
          const aim = getTouchDragAimPoint(touchDragState.shadow);
          updateTouchHoverThrottled(aim);
          updateTouchMagnifier(touchLatestPoint);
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
    dropResult = locateBoardDrop(
      { clientX: point.x, clientY: point.y },
      null,
      touchDragState?.payload,
    );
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
  syncTouchMagnifierHover();
}

function handleTileTouchMove(event) {
  const state = touchDragState;
  if (!state) {
    return;
  }

  let point = null;
  if (usePointerDrag && event.pointerId != null) {
    if (touchPrimaryId != null && event.pointerId !== touchPrimaryId) {
      return;
    }
    point = { x: event.clientX, y: event.clientY };
  } else {
    const touch = findTrackedTouch(event.touches);
    if (touch) {
      point = { x: touch.clientX, y: touch.clientY };
    } else if (touchLatestPoint) {
      // Keep the shadow moving if the browser briefly drops this touch from the list.
      point = { ...touchLatestPoint };
    } else {
      return;
    }
  }

  event.preventDefault();
  noteTouchDragActivity();

  // Check if we've moved enough to consider this a drag
  if (!state.hasMoved && touchStartPosition) {
    const dx = point.x - touchStartPosition.x;
    const dy = point.y - touchStartPosition.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance > MIN_DRAG_DISTANCE) {
      state.hasMoved = true;
    }
  }

  // Stash the latest touch point so rAF / auto-scroll can read it.
  touchLatestPoint = { x: point.x, y: point.y };
  state.shadow.dataset.x = String(point.x);
  state.shadow.dataset.y = String(point.y);

  // Trigger edge auto-scroll based on distance from viewport edges.
  updateTouchAutoScroll(point.x, point.y);

  // rAF-throttle the actual DOM updates (shadow position + hover) — avoids jank.
  if (touchMoveRaf == null) {
    touchMoveRaf = requestAnimationFrame(() => {
      touchMoveRaf = null;
      const s = touchDragState;
      const p = touchLatestPoint;
      if (!s || !p) return;
      updateTouchShadowPosition(s.shadow, p.x, p.y);
      if (s.hasMoved) {
        const aim = getTouchDragAimPoint(s.shadow);
        updateTouchHoverThrottled(aim);
        updateTouchMagnifier(p);
      }
    });
  }
}

function handleTileTouchEnd(event) {
  const state = touchDragState;
  if (!state) {
    return;
  }

  if (usePointerDrag) {
    if (event.pointerId != null && touchPrimaryId != null && event.pointerId !== touchPrimaryId) {
      return;
    }
  } else {
    const touch = findTrackedTouch(event.changedTouches);
    if (touch && touchPrimaryId != null && touch.identifier !== touchPrimaryId) {
      if (isTouchIdentifierActive(touchPrimaryId, event.touches)) {
        return;
      }
    }
  }

  event.preventDefault();
  const finger = dragPointFromEvent(event) || touchLatestPoint;
  if (finger && state.shadow) {
    updateTouchShadowPosition(state.shadow, finger.x, finger.y);
  }
  finishTouchDrag(getTouchDragAimPoint(state.shadow));
}

function handleTileTouchCancel() {
  finishTouchDrag(touchLatestPoint, { cancelled: true });
}

function finishTouchDrag(dropPoint, options = {}) {
  const state = touchDragState;
  if (!state) {
    return;
  }

  const { tile, payload, shadow, hasMoved } = state;
  const normalizedDrop =
    normalizeDropPoint(dropPoint) ||
    getTouchDragAimPoint(shadow) ||
    touchLatestPoint;

  try {
    if (options.cancelled || !hasMoved || !normalizedDrop) {
      if (options.cancelled) {
        restoreBoardTileAfterFailedDrop(payload);
      }
      return;
    }

    currentDragTile = tile;
    const target = document.elementFromPoint(normalizedDrop.x, normalizedDrop.y);
    const dropSuccess = processTouchDropTarget(target, payload, normalizedDrop, shadow);
    if (!dropSuccess) {
      restoreBoardTileAfterFailedDrop(payload);
      if (tile?.isConnected) {
        triggerTileShake(tile);
      }
    }
  } finally {
    restoreDragSourceTile(tile);
    cleanupTouchDrag();
    currentDragTile = null;
    touchStartPosition = null;
  }
}

// Legacy helper retained for any external callers; the new path uses
// updateTouchHoverThrottled which is far cheaper.
function updateTouchHover(touch) {
  updateTouchHoverThrottled({ x: touch.clientX, y: touch.clientY });
}

function cleanupTouchDrag() {
  const state = touchDragState;
  if (state) {
    state.magnifierCloneReady = false;
    state.magnifierClonePending = false;
    state.magnifierZoom = null;
  }
  releaseTouchDragCapture(state?.tile, touchPrimaryId);
  restoreDragSourceTile(state?.tile);

  if (state?.shadow) {
    state.shadow.remove();
  }

  // Remove any drag shadows left in the DOM (e.g. missed touchend)
  document.querySelectorAll('.drag-shadow').forEach((ghost) => {
    ghost.remove();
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
  stopTouchDragWatchdog();
  hideTouchMagnifier();
  document.body.classList.remove('touch-drag-active');
  touchPrimaryId = null;
  touchLatestPoint = null;
  touchLastHoverKey = null;
  touchLastActivityAt = 0;
  touchAutoScrollLastMoveAt = 0;

  detachTouchDragListeners();
  touchDragState = null;
}

function touchDragShadowTransform(magnified) {
  // Center on finger X; place the whole tile above the finger so the drop target
  // under the fingertip matches where you're aiming (esp. near screen edges).
  const gap = TOUCH_DRAG_TILE_GAP_PX + TOUCH_DRAG_TILE_OFFSET_Y_PX;
  const scale = magnified ? ' scale(1.35)' : '';
  return `translate(-50%, calc(-100% - ${gap}px))${scale}`;
}

// Center of the dragged tile (for normal touch drag without zoom lens).
function getTouchDragTilePoint(shadow) {
  if (shadow?.isConnected) {
    const rect = shadow.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      };
    }
  }
  return touchLatestPoint ? { ...touchLatestPoint } : null;
}

function shouldAimTouchDragAtFinger() {
  if (!shouldUseTouchMagnifier() || !isDragMagnifierEnabled()) {
    return false;
  }
  if (!touchLatestPoint) {
    return false;
  }
  return isPointNearBoardArea(touchLatestPoint.x, touchLatestPoint.y);
}

function getTouchDragAimPoint(shadow) {
  const finger = touchLatestPoint ? { ...touchLatestPoint } : null;
  if (shouldAimTouchDragAtFinger()) {
    return finger;
  }
  return getTouchDragTilePoint(shadow) || finger;
}

function updateTouchShadowPosition(shadow, x, y) {
  if (!shadow) {
    return;
  }
  const magnified = shadow.classList.contains('drag-shadow-magnified');
  shadow.style.setProperty('--drag-finger-gap', `${TOUCH_DRAG_TILE_GAP_PX}px`);
  shadow.style.setProperty('--drag-finger-lift', `${TOUCH_DRAG_TILE_OFFSET_Y_PX}px`);
  shadow.style.left = `${x}px`;
  shadow.style.top = `${y}px`;
  shadow.style.setProperty('transform', touchDragShadowTransform(magnified), 'important');
}

function isDragMagnifierEnabled() {
  const stored = localStorage.getItem(STORAGE_KEYS.dragMagnifier);
  if (stored === null) {
    return true;
  }
  return stored !== '0';
}

function setDragMagnifierEnabled(enabled) {
  localStorage.setItem(STORAGE_KEYS.dragMagnifier, enabled ? '1' : '0');
}

function shouldUseTouchMagnifier() {
  if (!isDragMagnifierEnabled()) {
    return false;
  }
  return (
    window.matchMedia('(pointer: coarse)').matches ||
    window.matchMedia('(hover: none)').matches ||
    window.innerWidth < 900
  );
}

function ensureTouchMagnifier() {
  if (touchMagnifierRoot) {
    return;
  }
  touchMagnifierRoot = document.createElement('div');
  touchMagnifierRoot.className = 'touch-drag-magnifier hidden';
  touchMagnifierRoot.setAttribute('aria-hidden', 'true');
  touchMagnifierScaler = document.createElement('div');
  touchMagnifierScaler.className = 'touch-drag-magnifier-scaler';
  touchMagnifierRoot.appendChild(touchMagnifierScaler);
  const reticle = document.createElement('div');
  reticle.className = 'touch-drag-magnifier-reticle';
  touchMagnifierRoot.appendChild(reticle);
  document.body.appendChild(touchMagnifierRoot);
}

function isPointNearBoardArea(x, y) {
  const boardRect = boardEl.getBoundingClientRect();
  const t = TOUCH_BOARD_PROXIMITY_PX;
  return (
    x >= boardRect.left - t &&
    x <= boardRect.right + t &&
    y >= boardRect.top - t &&
    y <= boardRect.bottom + t
  );
}

function touchMagnifierZoomForBoard(boardRect) {
  const cellWidth = boardRect.width / BOARD_SIZE;
  return Math.min(
    TOUCH_MAGNIFIER_ZOOM_MAX,
    Math.max(TOUCH_MAGNIFIER_ZOOM_MIN, 52 / Math.max(cellWidth, 12)),
  );
}

function pickMagnifierAnchorLeftOfFinger(x, y, lensW, lensH) {
  const vw = window.visualViewport?.width || window.innerWidth;
  const vh = window.visualViewport?.height || window.innerHeight;
  const offsetTop = window.visualViewport?.offsetTop || 0;
  let left = x - lensW - TOUCH_MAGNIFIER_FINGER_GAP_PX;
  let top = y - lensH / 2;
  left = Math.max(8, Math.min(left, vw - lensW - 8));
  top = Math.max(offsetTop + 8, Math.min(top, offsetTop + vh - lensH - 8));
  return { left, top };
}

function refreshTouchMagnifierClone() {
  if (!touchMagnifierScaler) {
    return;
  }
  touchMagnifierScaler.querySelectorAll('.board').forEach((node) => node.remove());
  const clone = boardEl.cloneNode(true);
  clone.removeAttribute('id');
  clone.setAttribute('aria-hidden', 'true');
  touchMagnifierScaler.appendChild(clone);
  syncTouchMagnifierHover();
}

function syncTouchMagnifierHover() {
  const clone = touchMagnifierScaler?.querySelector('.board');
  if (!clone) {
    return;
  }
  for (let i = 0; i < boardEl.children.length; i += 1) {
    const live = boardEl.children[i];
    const copy = clone.children[i];
    if (!copy) {
      continue;
    }
    copy.classList.toggle('drag-hover', live.classList.contains('drag-hover'));
  }
}

function hideTouchMagnifier() {
  if (touchMagnifierRoot) {
    touchMagnifierRoot.classList.add('hidden');
  }
  const shadow = touchDragState?.shadow;
  if (shadow) {
    shadow.classList.remove('drag-shadow-magnified');
    if (touchLatestPoint) {
      updateTouchShadowPosition(shadow, touchLatestPoint.x, touchLatestPoint.y);
    }
  }
}

function positionTouchMagnifier(point) {
  if (!touchMagnifierRoot || !touchMagnifierScaler || !point) {
    return;
  }
  const state = touchDragState;
  if (!state) {
    return;
  }
  const lensW = TOUCH_MAGNIFIER_SIZE_PX;
  const lensH = TOUCH_MAGNIFIER_SIZE_PX;
  const boardRect = boardEl.getBoundingClientRect();
  if (state.magnifierZoom == null) {
    state.magnifierZoom = touchMagnifierZoomForBoard(boardRect);
  }
  const anchor = pickMagnifierAnchorLeftOfFinger(point.x, point.y, lensW, lensH);
  const zoom = state.magnifierZoom;
  touchMagnifierRoot.style.width = `${lensW}px`;
  touchMagnifierRoot.style.height = `${lensH}px`;
  touchMagnifierRoot.style.left = `${anchor.left}px`;
  touchMagnifierRoot.style.top = `${anchor.top}px`;

  // Magnifier follows the finger; drop targeting uses the tile center separately.
  const bx = point.x - boardRect.left;
  const by = point.y - boardRect.top;
  touchMagnifierScaler.style.left = `${lensW / 2 - bx * zoom}px`;
  touchMagnifierScaler.style.top = `${lensH / 2 - by * zoom}px`;
  touchMagnifierScaler.style.transform = `scale(${zoom})`;
  syncTouchMagnifierHover();
}

function scheduleTouchMagnifierClone() {
  const state = touchDragState;
  if (!state || state.magnifierCloneReady || state.magnifierClonePending) {
    return;
  }
  state.magnifierClonePending = true;
  requestAnimationFrame(() => {
    const live = touchDragState;
    if (!live) {
      return;
    }
    live.magnifierClonePending = false;
    if (!live.hasMoved) {
      return;
    }
    refreshTouchMagnifierClone();
    live.magnifierCloneReady = true;
    if (touchLatestPoint) {
      positionTouchMagnifier(touchLatestPoint);
    }
  });
}

function updateTouchMagnifier(point) {
  if (!point || !shouldUseTouchMagnifier() || !touchDragState?.hasMoved) {
    hideTouchMagnifier();
    return;
  }
  if (!isPointNearBoardArea(point.x, point.y)) {
    hideTouchMagnifier();
    return;
  }

  ensureTouchMagnifier();
  const state = touchDragState;
  if (!state.magnifierCloneReady) {
    scheduleTouchMagnifierClone();
    if (!touchMagnifierScaler.querySelector('.board')) {
      return;
    }
  }

  touchMagnifierRoot.classList.remove('hidden');
  state.shadow?.classList.add('drag-shadow-magnified');
  if (state.shadow && touchLatestPoint) {
    updateTouchShadowPosition(state.shadow, touchLatestPoint.x, touchLatestPoint.y);
  }
  positionTouchMagnifier(point);
}

function isPointOverRack(x, y) {
  if (!rackEl || x == null || y == null) {
    return false;
  }
  const rackRect = rackEl.getBoundingClientRect();
  if (
    x >= rackRect.left &&
    x <= rackRect.right &&
    y >= rackRect.top &&
    y <= rackRect.bottom
  ) {
    return true;
  }
  const stack = document.elementsFromPoint(x, y);
  for (let i = 0; i < stack.length; i += 1) {
    if (stack[i].closest?.('#rack')) {
      return true;
    }
  }
  return false;
}

function getTouchDropFingerPoint(touchOrPoint) {
  return touchLatestPoint || normalizeDropPoint(touchOrPoint);
}

function processTouchDropTarget(target, payload, touchOrPoint, shadow) {
  if (!payload) {
    return false;
  }
  if (payload.source === 'board') {
    const finger = getTouchDropFingerPoint(touchOrPoint);
    if (finger && isPointOverRack(finger.x, finger.y)) {
      returnTileToRack(payload);
      return true;
    }
    const rackTarget = target?.closest && target.closest('#rack');
    if (rackTarget) {
      returnTileToRack(payload);
      return true;
    }
  }

  const dropResult = locateBoardDrop(touchOrPoint, shadow, payload);
  if (dropResult) {
    return placeTileFromPayload(payload, dropResult.row, dropResult.col);
  }

  return false;
}

function locateBoardDrop(touchOrPoint, shadow, payload) {
  const point = getTouchDragAimPoint(shadow) || normalizeDropPoint(touchOrPoint);
  const x = point?.x;
  const y = point?.y;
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
        return resolveTargetCell(r, c, payload);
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

  if (distance > TOUCH_SNAP_DISTANCE) {
    return null;
  }

  return resolveTargetCell(row, col, payload);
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

function resolveBoardTile(board, row, col) {
  const cell = board?.[row]?.[col];
  if (!cell) {
    return null;
  }
  if (typeof cell === 'object') {
    return {
      letter: cell.letter || cell.L || '',
      blank: Boolean(cell.blank),
    };
  }
  const raw = String(cell);
  if (!raw) {
    return null;
  }
  // Server may store blanks as lowercase; board letters array is uppercased.
  const tiles = lastState?.boardTiles;
  const rich = tiles?.[row]?.[col];
  if (rich && typeof rich === 'object') {
    return {
      letter: rich.letter || raw.toUpperCase(),
      blank: Boolean(rich.blank),
    };
  }
  return {
    letter: raw.toUpperCase(),
    blank: raw !== raw.toUpperCase() && raw !== '*',
  };
}

function createTile(letter, options = {}) {
  const tile = document.createElement('div');
  tile.className = 'tile';

  const isUniversal = letter === '*';
  const isBlank = Boolean(options.blank) || (options.pending && options.selectedLetter && letter === '*');
  if (isUniversal) {
    tile.classList.add('universal');
    if (options.pending && options.selectedLetter) {
      tile.textContent = options.selectedLetter;
      tile.dataset.originalLetter = '*';
      tile.classList.add('blank-origin');
    } else {
      tile.textContent = '★';
    }
  } else {
    tile.textContent = String(letter || '').toUpperCase();
    if (options.blank) {
      tile.classList.add('blank-origin', 'universal');
    }
  }

  const displayLetter = isUniversal
    ? (options.selectedLetter || '*')
    : String(letter || '').toUpperCase();
  const pointValue =
    isUniversal || options.blank || isBlank
      ? 0
      : TILE_VALUES[displayLetter] || 0;
  const pointElement = document.createElement('div');
  pointElement.className = 'tile-point-value';
  pointElement.textContent = pointValue;
  tile.appendChild(pointElement);

  if (options.tileIndex != null && exchangeMode && !options.pending && !options.locked) {
    tile.classList.toggle('exchange-selected', exchangeSelectedIndices.has(options.tileIndex));
    tile.addEventListener('click', (event) => {
      if (!exchangeMode) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      toggleExchangeSelection(options.tileIndex);
    });
  }
  
  if (options.locked) {
    tile.classList.add('locked', 'on-board');
    tile.draggable = false;
  } else {
    const allowDrag = options.draggable !== false && !exchangeMode;
    tile.draggable = allowDrag;
    tile.dataset.letter = letter;
    tile.dataset.tileIndex = options.tileIndex != null ? String(options.tileIndex) : '';
    // Keep tiles interactive in exchange mode (click to select); only dim when
    // truly not the player's turn.
    if (!allowDrag && !exchangeMode) {
      tile.classList.add('disabled');
    } else if (allowDrag) {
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
        if (exchangeMode) {
          event.preventDefault();
          return;
        }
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
      if (usePointerDrag) {
        tile.addEventListener(
          'pointerdown',
          (event) => {
            if (event.pointerType === 'mouse') {
              return;
            }
            handleTileTouchStart(event, tile, buildPayload());
          },
          { passive: false },
        );
      } else {
        tile.addEventListener(
          'touchstart',
          (event) => {
            handleTileTouchStart(event, tile, buildPayload());
          },
          { passive: false },
        );
      }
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
    } else if (
      event.animationName === 'tile-pickup' ||
      event.animationName === 'tile-pickup-board'
    ) {
      tile.classList.remove('picking-up');
      tile.classList.remove('dragging-source');
      tile.style.opacity = '';
      tile.style.visibility = '';
      tile.style.transform = '';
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
    if (previewWarningEl) {
      previewWarningEl.classList.add('hidden');
      previewWarningEl.textContent = '';
    }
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
      if (previewWarningEl) {
        if (Array.isArray(data.invalidWords) && data.invalidWords.length) {
          previewWarningEl.textContent = `May not be in dictionary: ${data.invalidWords.join(', ')}`;
          previewWarningEl.classList.remove('hidden');
        } else {
          previewWarningEl.textContent = data.bingo
            ? `Preview includes bingo bonus (+50). Total ${data.score}.`
            : '';
          previewWarningEl.classList.toggle('hidden', !data.bingo);
        }
      }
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
      const rejection = new Error(data.error || 'Move rejected');
      if (Array.isArray(data.invalidWords)) {
        rejection.invalidWords = data.invalidWords;
      }
      throw rejection;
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
    if (previewWarningEl) {
      previewWarningEl.classList.add('hidden');
      previewWarningEl.textContent = '';
    }
    redraw(); // Redraw immediately with optimistic update
    const bingoNote = data.bingo ? ' (Bingo +50!)' : '';
    updateStatus(`Move accepted! Scored ${data.score} points${bingoNote}.`, false);
    if (data.gameOver) {
      lastState = { ...(lastState || {}), gameOver: true, finalScores: data.finalScores, gameOverReason: data.gameOverReason };
      maybeShowGameOver({ ...lastState, gameOver: true, finalScores: data.finalScores, gameOverReason: data.gameOverReason });
    }
    fetchState(); // Fetch in background to sync and get new rack
  } catch (error) {
    console.error(error);
    const message = error.message || 'Move rejected. Check your placement.';
    if (isInvalidWordError(message)) {
      showInvalidWordToast(message, error.invalidWords);
    } else {
      updateStatus(message, true);
    }
  }
}

function isInvalidWordError(message) {
  return /invalid word/i.test(String(message || '').trim());
}

function ensureInvalidWordToastHost() {
  if (!invalidWordToastEl || !boardAreaEl) {
    return null;
  }
  if (invalidWordToastEl.parentElement !== boardAreaEl) {
    const fullscreenBtn = boardAreaEl.querySelector('.fullscreen-btn');
    if (fullscreenBtn) {
      boardAreaEl.insertBefore(invalidWordToastEl, fullscreenBtn);
    } else {
      boardAreaEl.appendChild(invalidWordToastEl);
    }
  }
  return boardAreaEl;
}

function parseInvalidWords(message) {
  const match = String(message || '').match(/^invalid word:\s*(.+)$/i);
  if (!match) {
    return [];
  }
  return match[1]
    .split(',')
    .map((word) => word.trim())
    .filter(Boolean);
}

function pickPrimaryInvalidWord(invalidWords, parsedWords) {
  if (Array.isArray(invalidWords) && invalidWords.length) {
    const withPositions = invalidWords.filter(
      (entry) => Array.isArray(entry?.positions) && entry.positions.length
    );
    if (withPositions.length) {
      const pendingKeys = new Set(Object.keys(pendingPlacements));
      const scored = withPositions.map((entry) => {
        const overlap = entry.positions.filter((pos) =>
          pendingKeys.has(makeCellKey(pos.row, pos.col))
        ).length;
        return { entry, overlap };
      });
      scored.sort((a, b) => b.overlap - a.overlap);
      return scored[0].entry;
    }
    return invalidWords[0];
  }
  if (parsedWords.length) {
    return { word: parsedWords[0], positions: [] };
  }
  return null;
}

function computeInvalidWordAnchor(invalidWords, parsedWords) {
  const primary = pickPrimaryInvalidWord(invalidWords, parsedWords);
  const positions = primary?.positions;
  if (!Array.isArray(positions) || !positions.length || !boardEl) {
    if (boardEl) {
      const boardRect = boardEl.getBoundingClientRect();
      return {
        x: boardRect.left + boardRect.width / 2,
        y: boardRect.top + boardRect.height / 2,
      };
    }
    return null;
  }

  const rects = positions
    .map(({ row, col }) => {
      const cellIndex = row * BOARD_SIZE + col;
      const cell = boardEl.children[cellIndex];
      return cell?.getBoundingClientRect();
    })
    .filter((rect) => rect && rect.width > 0);

  if (!rects.length) {
    return null;
  }

  const left = Math.min(...rects.map((rect) => rect.left));
  const right = Math.max(...rects.map((rect) => rect.right));
  const top = Math.min(...rects.map((rect) => rect.top));
  return {
    x: (left + right) / 2,
    y: top,
  };
}

function getInvalidWordToastBubble() {
  return invalidWordToastEl?.querySelector('.invalid-word-toast-bubble');
}

function measureInvalidWordToastSize() {
  if (!invalidWordToastEl) {
    return { width: 0, height: 0 };
  }
  const bubble = getInvalidWordToastBubble();
  if (bubble) {
    bubble.classList.remove('pop-in');
  }
  void invalidWordToastEl.offsetWidth;
  return {
    width: invalidWordToastEl.offsetWidth,
    height: invalidWordToastEl.offsetHeight,
  };
}

function clampInvalidWordToastPosition(x, y, size, hostRect) {
  if (!invalidWordToastEl) {
    return { x, y };
  }
  const pad = 6;
  const width = size?.width || invalidWordToastEl.offsetWidth || 80;
  const height = size?.height || invalidWordToastEl.offsetHeight || 24;
  const bounds = hostRect || {
    left: 0,
    top: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  };
  const minX = bounds.left + pad + width / 2;
  const maxX = bounds.left + bounds.width - pad - width / 2;
  const minY = bounds.top + pad + height + 4;
  const maxY = bounds.top + bounds.height - pad;
  const clampedX = Math.max(minX, Math.min(maxX, x));
  const clampedY = Math.max(minY, Math.min(maxY, y));
  return { x: clampedX, y: clampedY };
}

function positionInvalidWordToast(invalidWords, parsedWords) {
  if (!invalidWordToastEl) {
    return;
  }
  const host = ensureInvalidWordToastHost();
  const anchor = computeInvalidWordAnchor(invalidWords, parsedWords);
  if (!anchor) {
    return;
  }
  const hostRect = host
    ? host.getBoundingClientRect()
    : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  const size = measureInvalidWordToastSize();
  const clampedViewport = clampInvalidWordToastPosition(
    anchor.x,
    anchor.y,
    size,
    hostRect
  );
  const clamped = {
    x: clampedViewport.x - hostRect.left,
    y: clampedViewport.y - hostRect.top,
  };
  invalidWordToastEl.style.position = 'absolute';
  invalidWordToastEl.style.left = `${clamped.x}px`;
  invalidWordToastEl.style.top = `${clamped.y}px`;
}

function detachInvalidWordToastListeners() {
  if (!invalidWordToastReposition) {
    return;
  }
  window.removeEventListener('resize', invalidWordToastReposition);
  window.removeEventListener('scroll', invalidWordToastReposition, true);
  invalidWordToastReposition = null;
}

function clearStatusForInvalidWordToast() {
  if (!statusMessageEl) {
    return;
  }
  statusMessageEl.classList.remove('error');
  statusMessageEl.dataset.auto = '1';
  if (lastState) {
    if (!playerId) {
      statusMessageEl.textContent = 'Join the game to get a rack of tiles.';
    } else if (canPlayThisTurn) {
      statusMessageEl.textContent = 'Your turn! Place tiles on the board.';
      statusMessageEl.classList.add('success');
    } else if (currentPlayerName) {
      statusMessageEl.textContent = `Waiting for ${currentPlayerName}...`;
    } else {
      statusMessageEl.textContent = 'Waiting for another player to join.';
    }
  }
}

function showInvalidWordToast(message, invalidWords) {
  if (!invalidWordToastEl || !invalidWordToastWordsEl) {
    return;
  }
  ensureInvalidWordToastHost();
  clearStatusForInvalidWordToast();
  const parsedWords = parseInvalidWords(message);
  const primary = pickPrimaryInvalidWord(invalidWords, parsedWords);
  const labelWords = parsedWords.length
    ? parsedWords
    : Array.isArray(invalidWords)
      ? invalidWords.map((entry) => entry?.word).filter(Boolean)
      : [];
  const displayWord = primary?.word || labelWords[0] || '???';
  invalidWordToastWordsEl.textContent = displayWord;
  invalidWordToastEl.setAttribute(
    'aria-label',
    labelWords.length > 1
      ? `Not in dictionary: ${labelWords.join(', ')}`
      : `Not in dictionary: ${displayWord}`
  );

  if (invalidWordToastTimer) {
    clearTimeout(invalidWordToastTimer);
    invalidWordToastTimer = null;
  }
  if (invalidWordToastHideTimer) {
    clearTimeout(invalidWordToastHideTimer);
    invalidWordToastHideTimer = null;
  }
  detachInvalidWordToastListeners();

  const toastBubbleEl = getInvalidWordToastBubble();
  invalidWordToastEl.classList.remove('hidden', 'hiding');
  invalidWordToastEl.classList.add('preparing');
  if (toastBubbleEl) {
    toastBubbleEl.classList.remove('pop-in');
  }

  positionInvalidWordToast(invalidWords, parsedWords);

  invalidWordToastAnimatingUntil = Date.now() + 240;
  invalidWordToastReposition = () => {
    if (Date.now() < invalidWordToastAnimatingUntil) {
      return;
    }
    positionInvalidWordToast(invalidWords, parsedWords);
  };
  window.addEventListener('resize', invalidWordToastReposition);
  window.addEventListener('scroll', invalidWordToastReposition, true);

  requestAnimationFrame(() => {
    positionInvalidWordToast(invalidWords, parsedWords);
    requestAnimationFrame(() => {
      invalidWordToastEl.classList.remove('preparing');
      if (toastBubbleEl) {
        void toastBubbleEl.offsetWidth;
        toastBubbleEl.classList.add('pop-in');
      }
    });
  });

  invalidWordToastTimer = setTimeout(() => {
    hideInvalidWordToast();
  }, 3200);
}

function hideInvalidWordToast() {
  if (!invalidWordToastEl) {
    return;
  }
  invalidWordToastEl.classList.remove('preparing');
  invalidWordToastEl.classList.add('hiding');
  const toastBubbleEl = getInvalidWordToastBubble();
  if (toastBubbleEl) {
    toastBubbleEl.classList.remove('pop-in');
  }
  invalidWordToastAnimatingUntil = 0;
  detachInvalidWordToastListeners();
  if (invalidWordToastTimer) {
    clearTimeout(invalidWordToastTimer);
    invalidWordToastTimer = null;
  }
  if (invalidWordToastHideTimer) {
    clearTimeout(invalidWordToastHideTimer);
  }
  invalidWordToastHideTimer = setTimeout(() => {
    invalidWordToastEl.classList.add('hidden');
    invalidWordToastEl.classList.remove('hiding');
    invalidWordToastEl.style.left = '';
    invalidWordToastEl.style.top = '';
    invalidWordToastHideTimer = null;
  }, 140);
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
  exitExchangeMode();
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
    if (data.gameOver) {
      maybeShowGameOver({
        gameOver: true,
        finalScores: data.finalScores,
        gameOverReason: data.gameOverReason,
      });
    }
    fetchState(); // Refresh state to get updated turn info
  } catch (error) {
    console.error(error);
    updateStatus(error.message || 'Failed to pass turn.', true);
  }
}

function enterExchangeMode() {
  if (Object.keys(pendingPlacements).length) {
    pendingPlacements = {};
    universalTileSelections = {};
    previewScoreData = null;
  }
  exchangeMode = true;
  exchangeSelectedIndices = new Set();
  if (exchangeBarEl) {
    exchangeBarEl.classList.remove('hidden');
  }
  redraw();
  updateStatus('Select tiles on your rack to exchange.', false);
}

function exitExchangeMode() {
  exchangeMode = false;
  exchangeSelectedIndices = new Set();
  if (exchangeBarEl) {
    exchangeBarEl.classList.add('hidden');
  }
  updateExchangeConfirmState();
  if (lastState) {
    redraw();
  }
}

function toggleExchangeSelection(tileIndex) {
  if (tileIndex == null) {
    return;
  }
  if (exchangeSelectedIndices.has(tileIndex)) {
    exchangeSelectedIndices.delete(tileIndex);
  } else {
    exchangeSelectedIndices.add(tileIndex);
  }
  updateExchangeConfirmState();
  redraw();
}

function updateExchangeConfirmState() {
  if (!exchangeConfirmBtn) {
    return;
  }
  exchangeConfirmBtn.disabled = !exchangeMode || exchangeSelectedIndices.size === 0;
  exchangeConfirmBtn.textContent =
    exchangeSelectedIndices.size > 0
      ? `Exchange ${exchangeSelectedIndices.size} tile(s)`
      : 'Exchange selected';
}

async function confirmExchange() {
  if (!playerId || !exchangeMode || !exchangeSelectedIndices.size) {
    return;
  }
  if (!lastState?.yourRack) {
    return;
  }
  const tiles = [...exchangeSelectedIndices]
    .sort((a, b) => a - b)
    .map((idx) => lastState.yourRack[idx])
    .filter(Boolean);
  if (!tiles.length) {
    updateStatus('Select tiles to exchange.', true);
    return;
  }
  try {
    const response = await fetch('/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, tiles }),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data.error || 'Exchange failed');
    }
    exitExchangeMode();
    shuffledRack = null;
    updateStatus(data.message || 'Tiles exchanged.', false);
    fetchState();
  } catch (error) {
    updateStatus(error.message || 'Exchange failed.', true);
  }
}

function showTurnToast(message) {
  if (!turnToastEl || !message) {
    return;
  }
  turnToastEl.textContent = message;
  turnToastEl.classList.remove('hidden');
  turnToastEl.classList.add('show');
  window.clearTimeout(showTurnToast._timer);
  showTurnToast._timer = window.setTimeout(() => {
    turnToastEl.classList.remove('show');
    turnToastEl.classList.add('hidden');
  }, 2800);
}

function maybeShowGameOver(state) {
  if (!state?.gameOver || !gameOverOverlayEl) {
    return;
  }
  if (lastGameOverShown) {
    return;
  }
  lastGameOverShown = true;
  const reason = state.gameOverReason;
  if (gameOverReasonEl) {
    if (reason === 'rack_empty') {
      gameOverReasonEl.textContent = 'A player used their last tiles.';
    } else if (reason === 'consecutive_passes') {
      gameOverReasonEl.textContent = 'Game ended after consecutive passes.';
    } else {
      gameOverReasonEl.textContent = 'Final scores after leftover tiles.';
    }
  }
  if (gameOverStandingsEl) {
    gameOverStandingsEl.innerHTML = '';
    const standings = state.finalScores?.standings || [];
    standings.forEach((row, index) => {
      const li = document.createElement('li');
      const adj =
        typeof row.adjustment === 'number' && row.adjustment !== 0
          ? ` (${row.adjustment > 0 ? '+' : ''}${row.adjustment} leftover)`
          : '';
      li.textContent = `${index + 1}. ${row.name}: ${row.score} pts${adj}`;
      gameOverStandingsEl.appendChild(li);
    });
  }
  gameOverOverlayEl.classList.remove('hidden');
  appShellEl.classList.add('blurred');
}

function hideGameOverOverlay() {
  if (!gameOverOverlayEl) {
    return;
  }
  gameOverOverlayEl.classList.add('hidden');
  appShellEl.classList.remove('blurred');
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
  const entering = !document.body.classList.contains('fullscreen-mode');
  document.body.classList.toggle('fullscreen-mode', entering);

  if (entering) {
    if (document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  } else if (document.fullscreenElement && document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  }

  scheduleBoardRelayout();
}

// Initialise the app once the document is ready.
document.addEventListener('DOMContentLoaded', init);
