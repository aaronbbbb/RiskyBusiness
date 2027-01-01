/* ==========================================================================
   Risky Business — Client-Side Play-Money Parlor Engine
   Supports Coin Flip (Single & Double), Card Pull (Instant & Hi-Lo Streak),
   and Dice Roll (Felt Props & Custom Line), with Web Audio synth & localStorage.
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_KEY = 'risky_business_state_v1';
  const STARTING_BANKROLL = 2500;
  const MIN_WAGER = 5;

  /* ------------------------------------------------------------------------
     Cryptographically Fair Random Helpers
     ------------------------------------------------------------------------ */
  function randomInt(min, max) {
    const range = max - min + 1;
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const limit = Math.floor(0xffffffff / range) * range;
      const buf = new Uint32Array(1);
      let v;
      do {
        window.crypto.getRandomValues(buf);
        v = buf[0];
      } while (v >= limit);
      return min + (v % range);
    }
    return min + Math.floor(Math.random() * range);
  }

  function formatMoney(amount) {
    const abs = Math.abs(Math.round(amount));
    const formatted = '$' + abs.toLocaleString('en-US');
    return amount < 0 ? '-' + formatted : formatted;
  }

  function formatSignedMoney(amount) {
    const rounded = Math.round(amount);
    if (rounded > 0) return '+' + formatMoney(rounded);
    if (rounded < 0) return formatMoney(rounded);
    return '$0';
  }

  /* ------------------------------------------------------------------------
     Web Audio Tactile Synthesizer (Zero external files needed)
     ------------------------------------------------------------------------ */
  const SoundEngine = (() => {
    let ctx = null;

    function ensureContext() {
      if (!state.soundEnabled) return null;
      if (!ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        ctx = new AudioCtx();
      }
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return ctx;
    }

    function playTone(freq, duration, type = 'sine', gainPeak = 0.08, delay = 0) {
      const audio = ensureContext();
      if (!audio) return;
      const now = audio.currentTime + delay;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    return {
      chip() {
        playTone(1720, 0.055, 'triangle', 0.06, 0);
        playTone(2580, 0.04, 'sine', 0.04, 0.015);
      },
      coin() {
        playTone(1480, 0.14, 'sine', 0.07, 0);
        playTone(2217, 0.18, 'triangle', 0.05, 0.06);
        playTone(2960, 0.14, 'sine', 0.04, 0.14);
      },
      card() {
        playTone(320, 0.05, 'triangle', 0.06, 0);
        playTone(620, 0.045, 'sine', 0.035, 0.03);
      },
      dice() {
        const clicks = [0, 0.09, 0.19, 0.31, 0.45, 0.62];
        clicks.forEach((t, idx) => {
          playTone(240 + idx * 55 + randomInt(-25, 25), 0.045, 'square', 0.032, t);
        });
      },
      win() {
        playTone(523.25, 0.16, 'triangle', 0.08, 0);
        playTone(659.25, 0.18, 'triangle', 0.08, 0.09);
        playTone(783.99, 0.28, 'triangle', 0.09, 0.18);
      },
      loss() {
        playTone(220, 0.16, 'sine', 0.06, 0);
        playTone(174.61, 0.22, 'sine', 0.055, 0.09);
      },
    };
  })();

  /* ------------------------------------------------------------------------
     Deck & Odds Tables
     ------------------------------------------------------------------------ */
  const SUITS = [
    { key: 'spades', symbol: '♠', label: 'Spades', color: 'black' },
    { key: 'hearts', symbol: '♥', label: 'Hearts', color: 'red' },
    { key: 'diamonds', symbol: '♦', label: 'Diamonds', color: 'red' },
    { key: 'clubs', symbol: '♣', label: 'Clubs', color: 'black' },
  ];

  const RANKS = [
    { value: 2, label: '2' },
    { value: 3, label: '3' },
    { value: 4, label: '4' },
    { value: 5, label: '5' },
    { value: 6, label: '6' },
    { value: 7, label: '7' },
    { value: 8, label: '8' },
    { value: 9, label: '9' },
    { value: 10, label: '10' },
    { value: 11, label: 'J' },
    { value: 12, label: 'Q' },
    { value: 13, label: 'K' },
    { value: 14, label: 'A' },
  ];

  function createShuffledDeck() {
    const deck = [];
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        deck.push({
          suit: suit.key,
          symbol: suit.symbol,
          color: suit.color,
          value: rank.value,
          rank: rank.label,
        });
      }
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = randomInt(0, i);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }

  const COIN_BETS = {
    heads: { label: 'Heads', mult: 1.98 },
    tails: { label: 'Tails', mult: 1.98 },
    hh: { label: 'Both Heads', mult: 3.90 },
    split: { label: 'Split (H + T)', mult: 1.96 },
    tt: { label: 'Both Tails', mult: 3.90 },
  };

  const CARD_DRAW_BETS = {
    red: { label: 'Red', mult: 1.98, test: (c) => c.color === 'red' },
    black: { label: 'Black', mult: 1.98, test: (c) => c.color === 'black' },
    high: { label: 'High (8–A)', mult: 1.82, test: (c) => c.value >= 8 },
    low: { label: 'Low (2–7)', mult: 2.12, test: (c) => c.value <= 7 },
    spades: { label: 'Spades', mult: 3.92, test: (c) => c.suit === 'spades' },
    hearts: { label: 'Hearts', mult: 3.92, test: (c) => c.suit === 'hearts' },
    face: { label: 'Face Card', mult: 4.25, test: (c) => c.value >= 11 && c.value <= 13 },
    ace: { label: 'Any Ace', mult: 12.50, test: (c) => c.value === 14 },
  };

  const DICE_TABLE_BETS = {
    under7: { label: 'Under 7', mult: 2.35, test: (d1, d2) => d1 + d2 < 7 },
    seven: { label: 'Lucky 7', mult: 5.85, test: (d1, d2) => d1 + d2 === 7 },
    over7: { label: 'Over 7', mult: 2.35, test: (d1, d2) => d1 + d2 > 7 },
    doubles: { label: 'Any Doubles', mult: 5.85, test: (d1, d2) => d1 === d2 },
    even: { label: 'Even Sum', mult: 1.96, test: (d1, d2) => (d1 + d2) % 2 === 0 },
    odd: { label: 'Odd Sum', mult: 1.96, test: (d1, d2) => (d1 + d2) % 2 === 1 },
    snake: { label: 'Snake Eyes (2)', mult: 34.00, test: (d1, d2) => d1 + d2 === 2 },
    boxcars: { label: 'Boxcars (12)', mult: 34.00, test: (d1, d2) => d1 + d2 === 12 },
  };

  // Exact ways to roll sum 2..12 with two 6-sided dice
  const TWO_D6_WAYS = {
    2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6,
    8: 5, 9: 4, 10: 3, 11: 2, 12: 1,
  };

  function getSliderOdds(dir, target) {
    let winWays = 0;
    for (let s = 2; s <= 12; s++) {
      if ((dir === 'over' && s > target) || (dir === 'under' && s < target)) {
        winWays += TWO_D6_WAYS[s];
      }
    }
    const chance = (winWays / 36) * 100;
    const mult = Number(((36 / winWays) * 0.98).toFixed(2));
    const rangeText = dir === 'over'
      ? (target + 1 === 12 ? 'Win on 12' : `Win on ${target + 1}–12`)
      : (target - 1 === 2 ? 'Win on 2' : `Win on 2–${target - 1}`);
    return { winWays, chance, mult, rangeText };
  }

  // Exact front-facing orientation for each die face (matches CSS cube transforms)
  const DIE_FACE_ROTATION = {
    1: { x: 0, y: 0 },
    2: { x: 0, y: -90 },
    3: { x: -90, y: 0 },
    4: { x: 90, y: 0 },
    5: { x: 0, y: 90 },
    6: { x: 0, y: 180 },
  };

  /* ------------------------------------------------------------------------
     Application State
     ------------------------------------------------------------------------ */
  const defaultPersisted = {
    bankroll: STARTING_BANKROLL,
    soundEnabled: true,
    stats: {
      rounds: 0,
      wins: 0,
      net: 0,
      bestWin: 0,
    },
    history: [],
  };

  function loadPersisted() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(defaultPersisted);
      const parsed = JSON.parse(raw);
      return {
        bankroll: Number.isFinite(parsed.bankroll) ? Math.max(0, Math.round(parsed.bankroll)) : STARTING_BANKROLL,
        soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
        stats: {
          rounds: Number(parsed.stats?.rounds) || 0,
          wins: Number(parsed.stats?.wins) || 0,
          net: Number(parsed.stats?.net) || 0,
          bestWin: Number(parsed.stats?.bestWin) || 0,
        },
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, 25) : [],
      };
    } catch {
      return structuredClone(defaultPersisted);
    }
  }

  const persisted = loadPersisted();

  const state = {
    ...persisted,
    activeGame: 'coin',
    wager: 100,
    isBusy: false,

    // Coin Flip
    coinMode: 'single',
    coinBetSingle: 'heads',
    coinBetDouble: 'hh',
    coinStreak: 0,
    coinAngles: [0, 0],

    // Card Pull
    cardMode: 'draw',
    cardDrawBet: 'red',
    deck: createShuffledDeck(),
    recentCards: [],
    hilo: {
      active: false,
      wager: 0,
      currentCard: null,
      streak: 0,
      multiplier: 1,
    },

    // Dice Roll
    diceMode: 'table',
    diceTableBet: 'under7',
    diceSliderDir: 'over',
    diceSliderTarget: 7,
    diceSpinTurns: [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ],
  };

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        bankroll: state.bankroll,
        soundEnabled: state.soundEnabled,
        stats: state.stats,
        history: state.history.slice(0, 25),
      }));
    } catch {
      // Ignore storage quota errors in private browsing
    }
  }

  /* ------------------------------------------------------------------------
     DOM References
     ------------------------------------------------------------------------ */
  const el = {
    tabs: document.querySelectorAll('.nav-tab'),
    panels: {
      coin: document.getElementById('panel-coin'),
      cards: document.getElementById('panel-cards'),
      dice: document.getElementById('panel-dice'),
    },
    bankrollValue: document.getElementById('bankroll-value'),
    bankrollDelta: document.getElementById('bankroll-delta'),
    btnRefill: document.getElementById('btn-refill'),
    btnSound: document.getElementById('btn-sound'),
    tableStatus: document.getElementById('table-status'),

    // Wager Dock
    wagerInput: document.getElementById('wager-input'),
    chips: document.querySelectorAll('.poker-chip'),
    btnWagerHalf: document.getElementById('btn-wager-half'),
    btnWagerDouble: document.getElementById('btn-wager-double'),
    btnWagerMax: document.getElementById('btn-wager-max'),
    btnWagerClear: document.getElementById('btn-wager-clear'),
    payoutPreview: document.getElementById('payout-preview-value'),
    btnPrimaryPlay: document.getElementById('btn-primary-play'),
    primaryPlayLabel: document.getElementById('primary-play-label'),

    // Coin Flip
    coinPair: document.getElementById('coin-pair'),
    coinModeBtns: document.querySelectorAll('[data-coin-mode]'),
    coinBetsSingle: document.getElementById('coin-bets-single'),
    coinBetsDouble: document.getElementById('coin-bets-double'),
    coinBetTiles: document.querySelectorAll('[data-coin-bet]'),
    coinRigs: [document.getElementById('coin-rig-1'), document.getElementById('coin-rig-2')],
    coinBodies: [document.getElementById('coin-body-1'), document.getElementById('coin-body-2')],
    coinShadows: [document.getElementById('coin-shadow-1'), document.getElementById('coin-shadow-2')],
    coinStreak: document.getElementById('coin-streak'),
    coinLastResult: document.getElementById('coin-last-result'),

    // Card Pull
    cardModeBtns: document.querySelectorAll('[data-card-mode]'),
    cardBetsDraw: document.getElementById('card-bets-draw'),
    cardBetsHilo: document.getElementById('card-bets-hilo'),
    cardDrawTiles: document.querySelectorAll('[data-card-bet]'),
    shoeRemaining: document.getElementById('shoe-remaining'),
    btnReshuffle: document.getElementById('btn-reshuffle'),
    activeCard: document.getElementById('active-playing-card'),
    cardFront: document.getElementById('card-front-face'),
    cardRankTop: document.getElementById('card-rank-top'),
    cardSuitTop: document.getElementById('card-suit-top'),
    cardRankBottom: document.getElementById('card-rank-bottom'),
    cardSuitBottom: document.getElementById('card-suit-bottom'),
    cardCenterArt: document.getElementById('card-center-art'),
    recentCardsStrip: document.getElementById('recent-cards-strip'),
    hiloLiveBar: document.getElementById('hilo-live-bar'),
    hiloStreakVal: document.getElementById('hilo-streak-val'),
    hiloMultVal: document.getElementById('hilo-mult-val'),
    hiloPayoutVal: document.getElementById('hilo-payout-val'),
    btnHiloHigher: document.getElementById('btn-hilo-higher'),
    btnHiloLower: document.getElementById('btn-hilo-lower'),
    btnHiloCashout: document.getElementById('btn-hilo-cashout'),
    hiloHigherOdds: document.getElementById('hilo-higher-odds'),
    hiloLowerOdds: document.getElementById('hilo-lower-odds'),
    hiloCashoutLabel: document.getElementById('hilo-cashout-label'),

    // Dice Roll
    diceModeBtns: document.querySelectorAll('[data-dice-mode]'),
    diceBetsTable: document.getElementById('dice-bets-table'),
    diceBetsSlider: document.getElementById('dice-bets-slider'),
    diceBetTiles: document.querySelectorAll('[data-dice-bet]'),
    diceDirBtns: document.querySelectorAll('[data-dice-dir]'),
    diceSlider: document.getElementById('dice-target-slider'),
    sliderRuleText: document.getElementById('slider-rule-text'),
    sliderOddsText: document.getElementById('slider-odds-text'),
    dieCubes: [document.getElementById('die-cube-1'), document.getElementById('die-cube-2')],
    diceSumReadout: document.getElementById('dice-sum-readout'),
    dicePairReadout: document.getElementById('dice-pair-readout'),

    // Ledger & Dialog
    statRounds: document.getElementById('stat-rounds'),
    statWinrate: document.getElementById('stat-winrate'),
    statNet: document.getElementById('stat-net'),
    statBest: document.getElementById('stat-best'),
    historyList: document.getElementById('history-list'),
    btnClearLedger: document.getElementById('btn-clear-ledger'),
    refillDialog: document.getElementById('refill-dialog'),
    btnClaim1000: document.getElementById('btn-claim-1000'),
    btnReset2500: document.getElementById('btn-reset-2500'),
    btnCloseDialog: document.getElementById('btn-close-dialog'),
  };

  /* ------------------------------------------------------------------------
     UI Rendering Helpers
     ------------------------------------------------------------------------ */
  function setStatus(message, tone = 'neutral') {
    el.tableStatus.className = 'table-status';
    if (tone === 'win') el.tableStatus.classList.add('is-win');
    if (tone === 'loss') el.tableStatus.classList.add('is-loss');
    if (tone === 'push') el.tableStatus.classList.add('is-push');
    el.tableStatus.innerHTML = `<span class="status-text">${message}</span>`;
  }

  function showBankrollDelta(delta) {
    if (!delta) return;
    const node = el.bankrollDelta;
    node.textContent = formatSignedMoney(delta);
    node.className = 'vault-delta';
    // Force reflow so rapid consecutive bets retrigger animation cleanly
    void node.offsetWidth;
    node.classList.add(delta > 0 ? 'show-win' : 'show-loss');
  }

  function renderBankroll() {
    el.bankrollValue.textContent = formatMoney(state.bankroll);
  }

  function getActiveMultiplier() {
    if (state.activeGame === 'coin') {
      const key = state.coinMode === 'single' ? state.coinBetSingle : state.coinBetDouble;
      return COIN_BETS[key].mult;
    }
    if (state.activeGame === 'cards') {
      if (state.cardMode === 'hilo') {
        return state.hilo.active ? state.hilo.multiplier : 1.0;
      }
      return CARD_DRAW_BETS[state.cardDrawBet].mult;
    }
    if (state.diceMode === 'table') {
      return DICE_TABLE_BETS[state.diceTableBet].mult;
    }
    return getSliderOdds(state.diceSliderDir, state.diceSliderTarget).mult;
  }

  function renderWagerAndCta() {
    el.wagerInput.value = state.wager;

    const mult = getActiveMultiplier();
    const estimatedPayout = Math.round(state.wager * mult);

    if (state.activeGame === 'cards' && state.cardMode === 'hilo') {
      if (state.hilo.active) {
        el.payoutPreview.textContent = formatMoney(Math.round(state.hilo.wager * state.hilo.multiplier));
        el.primaryPlayLabel.textContent = 'Pick Hi / Lo Above';
        el.btnPrimaryPlay.disabled = true;
      } else {
        el.payoutPreview.textContent = 'Streak ×';
        el.primaryPlayLabel.textContent = 'Deal Opening Card';
        el.btnPrimaryPlay.disabled = state.isBusy;
      }
      return;
    }

    el.payoutPreview.textContent = formatMoney(estimatedPayout);
    if (state.activeGame === 'coin') {
      el.primaryPlayLabel.textContent = state.coinMode === 'single' ? 'Flip Coin' : 'Flip Both Coins';
    } else if (state.activeGame === 'cards') {
      el.primaryPlayLabel.textContent = 'Pull Card';
    } else {
      el.primaryPlayLabel.textContent = 'Roll Dice';
    }
    el.btnPrimaryPlay.disabled = state.isBusy;
  }

  function renderStatsAndHistory() {
    const { rounds, wins, net, bestWin } = state.stats;
    el.statRounds.textContent = rounds.toLocaleString('en-US');
    el.statWinrate.textContent = rounds > 0 ? `${Math.round((wins / rounds) * 100)}%` : '—';

    el.statNet.textContent = formatSignedMoney(net);
    el.statNet.className = 'stat-value';
    if (net > 0) el.statNet.classList.add('is-positive');
    if (net < 0) el.statNet.classList.add('is-negative');

    el.statBest.textContent = formatMoney(bestWin);

    if (state.history.length === 0) {
      el.historyList.innerHTML = '<li class="history-empty">Your play-money bets will appear here once you take your first shot.</li>';
      return;
    }

    el.historyList.innerHTML = state.history
      .map((item) => {
        const toneClass = item.net > 0 ? 'is-win' : item.net < 0 ? 'is-loss' : 'is-push';
        return `
          <li class="history-item">
            <div class="history-item-main">
              <span class="history-game-line">${item.game} · ${item.call}</span>
              <span class="history-detail-line">${item.outcome} · Wager ${formatMoney(item.wager)}</span>
            </div>
            <span class="history-payout ${toneClass}">${formatSignedMoney(item.net)}</span>
          </li>
        `;
      })
      .join('');
  }

  function recordRound({ game, call, outcome, wager, payout }) {
    const net = Math.round(payout - wager);
    state.stats.rounds += 1;
    if (net > 0) {
      state.stats.wins += 1;
      if (net > state.stats.bestWin) state.stats.bestWin = net;
    }
    state.stats.net += net;

    state.history.unshift({ game, call, outcome, wager, payout, net });
    if (state.history.length > 25) state.history.pop();

    saveState();
    renderStatsAndHistory();
  }

  function validateWager() {
    const raw = Math.round(Number(el.wagerInput.value) || 0);
    if (raw < MIN_WAGER) {
      setStatus(`Minimum wager is ${formatMoney(MIN_WAGER)}.`, 'loss');
      return null;
    }
    if (state.bankroll < MIN_WAGER) {
      setStatus('Out of play chips! Click Refill in the top bar for a complimentary stack.', 'loss');
      el.refillDialog.showModal();
      return null;
    }
    if (raw > state.bankroll) {
      setStatus(`Wager exceeds your ${formatMoney(state.bankroll)} play bankroll.`, 'loss');
      return null;
    }
    state.wager = raw;
    return raw;
  }

  /* ------------------------------------------------------------------------
     Game 1: Coin Flip Logic
     ------------------------------------------------------------------------ */
  function setCoinMode(mode) {
    if (state.isBusy) return;
    state.coinMode = mode;
    el.coinPair.dataset.mode = mode;
    el.coinModeBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.coinMode === mode);
    });
    el.coinBetsSingle.classList.toggle('is-hidden', mode !== 'single');
    el.coinBetsDouble.classList.toggle('is-hidden', mode !== 'double');
    renderWagerAndCta();
  }

  function playCoinFlip() {
    const wager = validateWager();
    if (!wager) return;

    state.isBusy = true;
    state.bankroll -= wager;
    renderBankroll();
    renderWagerAndCta();
    SoundEngine.coin();

    const isDouble = state.coinMode === 'double';
    const betKey = isDouble ? state.coinBetDouble : state.coinBetSingle;
    const betInfo = COIN_BETS[betKey];

    const flip1 = randomInt(0, 1) === 0 ? 'heads' : 'tails';
    const flip2 = isDouble ? (randomInt(0, 1) === 0 ? 'heads' : 'tails') : null;
    const flips = isDouble ? [flip1, flip2] : [flip1];

    setStatus(isDouble ? 'Coins in the air…' : 'Coin in the air…');

    flips.forEach((result, i) => {
      const targetMod = result === 'heads' ? 0 : 180;
      const baseTurns = Math.floor(state.coinAngles[i] / 360) * 360;
      const extraSpins = (5 + i) * 360;
      state.coinAngles[i] = baseTurns + extraSpins + targetMod;

      const rig = el.coinRigs[i];
      const shadow = el.coinShadows[i];
      rig.classList.remove('is-tossing');
      shadow.classList.remove('is-tossing');
      void rig.offsetWidth;
      rig.classList.add('is-tossing');
      shadow.classList.add('is-tossing');
      el.coinBodies[i].style.transform = `rotateY(${state.coinAngles[i]}deg)`;
    });

    window.setTimeout(() => {
      let won = false;
      let outcomeLabel = '';

      if (!isDouble) {
        won = flip1 === betKey;
        outcomeLabel = flip1 === 'heads' ? 'Heads' : 'Tails';
      } else {
        const hCount = (flip1 === 'heads' ? 1 : 0) + (flip2 === 'heads' ? 1 : 0);
        if (betKey === 'hh') won = hCount === 2;
        if (betKey === 'tt') won = hCount === 0;
        if (betKey === 'split') won = hCount === 1;
        outcomeLabel = `${flip1 === 'heads' ? 'H' : 'T'} + ${flip2 === 'heads' ? 'H' : 'T'}`;
      }

      const payout = won ? Math.round(wager * betInfo.mult) : 0;
      if (won) {
        state.bankroll += payout;
        state.coinStreak += 1;
        SoundEngine.win();
        showBankrollDelta(payout - wager);
        setStatus(`Landed ${outcomeLabel}! You won ${formatMoney(payout)} (${betInfo.mult.toFixed(2)}×).`, 'win');
      } else {
        state.coinStreak = 0;
        SoundEngine.loss();
        showBankrollDelta(-wager);
        setStatus(`Landed ${outcomeLabel}. Better luck on the next toss.`, 'loss');
      }

      el.coinStreak.textContent = state.coinStreak;
      el.coinLastResult.textContent = `Last: ${outcomeLabel}`;
      recordRound({
        game: 'Coin Flip',
        call: betInfo.label,
        outcome: outcomeLabel,
        wager,
        payout,
      });

      state.isBusy = false;
      renderBankroll();
      renderWagerAndCta();
    }, 1150);
  }

  /* ------------------------------------------------------------------------
     Game 2: Card Pull Logic (Instant Draw & Hi-Lo Streak)
     ------------------------------------------------------------------------ */
  function drawCardFromShoe() {
    if (state.deck.length < 8) {
      state.deck = createShuffledDeck();
    }
    const card = state.deck.pop();
    el.shoeRemaining.textContent = state.deck.length;
    return card;
  }

  function renderCardFace(card) {
    el.cardFront.classList.toggle('is-red', card.color === 'red');
    el.cardRankTop.textContent = card.rank;
    el.cardSuitTop.textContent = card.symbol;
    el.cardRankBottom.textContent = card.rank;
    el.cardSuitBottom.textContent = card.symbol;

    if (card.value >= 11 && card.value <= 13) {
      el.cardCenterArt.className = 'card-center-art is-court';
      el.cardCenterArt.innerHTML = `<span>${card.rank}</span><span class="court-pip">${card.symbol}</span>`;
    } else {
      el.cardCenterArt.className = 'card-center-art';
      el.cardCenterArt.textContent = card.symbol;
    }
  }

  function pushRecentCard(card) {
    state.recentCards.unshift(card);
    if (state.recentCards.length > 6) state.recentCards.pop();
    el.recentCardsStrip.innerHTML = state.recentCards
      .map((c) => `<span class="mini-card-pill ${c.color === 'red' ? 'is-red' : ''}">${c.rank}${c.symbol}</span>`)
      .join('');
  }

  function animateCardReveal(card, onDone) {
    SoundEngine.card();
    el.activeCard.classList.remove('is-flipped', 'is-dealing');
    void el.activeCard.offsetWidth;
    el.activeCard.classList.add('is-dealing');
    renderCardFace(card);

    window.setTimeout(() => {
      el.activeCard.classList.add('is-flipped');
    }, 110);

    window.setTimeout(() => {
      pushRecentCard(card);
      onDone();
    }, 620);
  }

  function setCardMode(mode) {
    if (state.isBusy) return;
    if (state.hilo.active && mode !== 'hilo') {
      setStatus('Finish or cash out your active Hi-Lo streak before switching modes.', 'push');
      return;
    }
    state.cardMode = mode;
    el.cardModeBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.cardMode === mode);
    });
    el.cardBetsDraw.classList.toggle('is-hidden', mode !== 'draw');
    el.cardBetsHilo.classList.toggle('is-hidden', mode !== 'hilo');
    el.hiloLiveBar.classList.toggle('is-hidden', mode !== 'hilo');
    updateHiloControls();
    renderWagerAndCta();
  }

  function playInstantCardDraw() {
    const wager = validateWager();
    if (!wager) return;

    state.isBusy = true;
    state.bankroll -= wager;
    renderBankroll();
    renderWagerAndCta();

    const betInfo = CARD_DRAW_BETS[state.cardDrawBet];
    const card = drawCardFromShoe();
    setStatus('Pulling from the shoe…');

    animateCardReveal(card, () => {
      const won = betInfo.test(card);
      const payout = won ? Math.round(wager * betInfo.mult) : 0;
      const cardText = `${card.rank}${card.symbol}`;

      if (won) {
        state.bankroll += payout;
        SoundEngine.win();
        showBankrollDelta(payout - wager);
        setStatus(`Pulled ${cardText}! ${betInfo.label} hits for ${formatMoney(payout)}.`, 'win');
      } else {
        SoundEngine.loss();
        showBankrollDelta(-wager);
        setStatus(`Pulled ${cardText}. ${betInfo.label} missed this round.`, 'loss');
      }

      recordRound({
        game: 'Card Pull',
        call: betInfo.label,
        outcome: cardText,
        wager,
        payout,
      });

      state.isBusy = false;
      renderBankroll();
      renderWagerAndCta();
    });
  }

  function getHiloStepMultipliers() {
    const cur = state.hilo.currentCard;
    if (!cur) return { higher: null, lower: null };
    const remaining = state.deck;
    const higherCount = remaining.filter((c) => c.value > cur.value).length;
    const lowerCount = remaining.filter((c) => c.value < cur.value).length;
    const nonTie = higherCount + lowerCount;

    const higherMult = higherCount > 0 ? Math.max(1.06, Number(((nonTie / higherCount) * 0.98).toFixed(2))) : null;
    const lowerMult = lowerCount > 0 ? Math.max(1.06, Number(((nonTie / lowerCount) * 0.98).toFixed(2))) : null;
    const higherPct = nonTie > 0 ? Math.round((higherCount / nonTie) * 100) : 0;
    const lowerPct = nonTie > 0 ? Math.round((lowerCount / nonTie) * 100) : 0;

    return {
      higher: higherMult ? { mult: higherMult, pct: higherPct } : null,
      lower: lowerMult ? { mult: lowerMult, pct: lowerPct } : null,
    };
  }

  function updateHiloControls() {
    const { active, streak, multiplier, wager } = state.hilo;
    el.hiloStreakVal.textContent = streak;
    el.hiloMultVal.textContent = `${multiplier.toFixed(2)}×`;
    const livePayout = active ? Math.round(wager * multiplier) : 0;
    el.hiloPayoutVal.textContent = formatMoney(livePayout);
    el.hiloCashoutLabel.textContent = formatMoney(livePayout);

    if (!active) {
      el.btnHiloHigher.disabled = true;
      el.btnHiloLower.disabled = true;
      el.btnHiloCashout.disabled = true;
      el.hiloHigherOdds.textContent = 'Deal first';
      el.hiloLowerOdds.textContent = 'Deal first';
      return;
    }

    const step = getHiloStepMultipliers();
    el.btnHiloHigher.disabled = state.isBusy || !step.higher;
    el.btnHiloLower.disabled = state.isBusy || !step.lower;
    el.btnHiloCashout.disabled = state.isBusy || streak < 1;

    el.hiloHigherOdds.textContent = step.higher
      ? `${step.higher.pct}% · ×${step.higher.mult.toFixed(2)}`
      : 'Top card';
    el.hiloLowerOdds.textContent = step.lower
      ? `${step.lower.pct}% · ×${step.lower.mult.toFixed(2)}`
      : 'Lowest card';
  }

  function startHiloRound() {
    const wager = validateWager();
    if (!wager) return;

    state.isBusy = true;
    state.bankroll -= wager;
    renderBankroll();

    const openingCard = drawCardFromShoe();
    state.hilo = {
      active: true,
      wager,
      currentCard: openingCard,
      streak: 0,
      multiplier: 1.0,
    };
    renderWagerAndCta();
    updateHiloControls();
    setStatus('Dealing your opening card…');

    animateCardReveal(openingCard, () => {
      state.isBusy = false;
      setStatus(`Opening card is ${openingCard.rank}${openingCard.symbol}. Call Higher or Lower (ties push).`);
      updateHiloControls();
      renderWagerAndCta();
    });
  }

  function guessHilo(direction) {
    if (!state.hilo.active || state.isBusy) return;
    const step = getHiloStepMultipliers();
    const chosen = direction === 'higher' ? step.higher : step.lower;
    if (!chosen) return;

    state.isBusy = true;
    updateHiloControls();

    const prev = state.hilo.currentCard;
    const next = drawCardFromShoe();
    setStatus(`Calling ${direction === 'higher' ? 'Higher' : 'Lower'} than ${prev.rank}${prev.symbol}…`);

    animateCardReveal(next, () => {
      const nextText = `${next.rank}${next.symbol}`;

      if (next.value === prev.value) {
        state.hilo.currentCard = next;
        state.isBusy = false;
        setStatus(`Matched ${nextText}! Exact tie — streak stays alive at ${state.hilo.multiplier.toFixed(2)}×.`, 'push');
        updateHiloControls();
        return;
      }

      const won = direction === 'higher' ? next.value > prev.value : next.value < prev.value;
      if (won) {
        state.hilo.currentCard = next;
        state.hilo.streak += 1;
        state.hilo.multiplier = Number((state.hilo.multiplier * chosen.mult).toFixed(2));
        state.isBusy = false;
        SoundEngine.win();
        const pot = Math.round(state.hilo.wager * state.hilo.multiplier);
        setStatus(`Pulled ${nextText}! Streak ${state.hilo.streak} — live pot is ${formatMoney(pot)}. Press on or Cash Out!`, 'win');
        updateHiloControls();
        renderWagerAndCta();
      } else {
        const lostWager = state.hilo.wager;
        const streakCount = state.hilo.streak;
        state.hilo = { active: false, wager: 0, currentCard: null, streak: 0, multiplier: 1 };
        state.isBusy = false;
        SoundEngine.loss();
        showBankrollDelta(-lostWager);
        setStatus(`Pulled ${nextText} — streak busted after ${streakCount} hit${streakCount === 1 ? '' : 's'}.`, 'loss');
        recordRound({
          game: 'Hi-Lo',
          call: `${direction === 'higher' ? 'Higher' : 'Lower'} (${streakCount}×)`,
          outcome: nextText,
          wager: lostWager,
          payout: 0,
        });
        updateHiloControls();
        renderWagerAndCta();
      }
    });
  }

  function cashOutHilo() {
    if (!state.hilo.active || state.hilo.streak < 1 || state.isBusy) return;
    const wager = state.hilo.wager;
    const mult = state.hilo.multiplier;
    const streak = state.hilo.streak;
    const payout = Math.round(wager * mult);

    state.bankroll += payout;
    state.hilo = { active: false, wager: 0, currentCard: null, streak: 0, multiplier: 1 };
    SoundEngine.win();
    showBankrollDelta(payout - wager);
    setStatus(`Cashed out at ${mult.toFixed(2)}× after ${streak} hit${streak === 1 ? '' : 's'} for ${formatMoney(payout)}!`, 'win');

    recordRound({
      game: 'Hi-Lo',
      call: `Cash Out (${streak} hit${streak === 1 ? '' : 's'})`,
      outcome: `${mult.toFixed(2)}×`,
      wager,
      payout,
    });

    renderBankroll();
    updateHiloControls();
    renderWagerAndCta();
  }

  /* ------------------------------------------------------------------------
     Game 3: Dice Roll Logic (3D Dual Ivory Cubes)
     ------------------------------------------------------------------------ */
  function setDiceMode(mode) {
    if (state.isBusy) return;
    state.diceMode = mode;
    el.diceModeBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.diceMode === mode);
    });
    el.diceBetsTable.classList.toggle('is-hidden', mode !== 'table');
    el.diceBetsSlider.classList.toggle('is-hidden', mode !== 'slider');
    updateSliderDisplay();
    renderWagerAndCta();
  }

  function updateSliderDisplay() {
    const info = getSliderOdds(state.diceSliderDir, state.diceSliderTarget);
    el.sliderRuleText.textContent = info.rangeText;
    el.sliderOddsText.textContent = `${info.chance.toFixed(1)}% · ${info.mult.toFixed(2)}×`;
  }

  function applyDieOrientation(index, faceValue, animateSpin = true) {
    const target = DIE_FACE_ROTATION[faceValue];
    if (animateSpin) {
      state.diceSpinTurns[index].x += 360 * randomInt(2, 3);
      state.diceSpinTurns[index].y += 360 * randomInt(2, 3);
    }
    const rx = state.diceSpinTurns[index].x + target.x;
    const ry = state.diceSpinTurns[index].y + target.y;
    el.dieCubes[index].style.transform = `rotateX(${rx}deg) rotateY(${ry}deg)`;
  }

  function playDiceRoll() {
    const wager = validateWager();
    if (!wager) return;

    state.isBusy = true;
    state.bankroll -= wager;
    renderBankroll();
    renderWagerAndCta();
    SoundEngine.dice();

    const d1 = randomInt(1, 6);
    const d2 = randomInt(1, 6);
    const sum = d1 + d2;

    setStatus('Rolling the bones…');
    applyDieOrientation(0, d1, true);
    applyDieOrientation(1, d2, true);

    window.setTimeout(() => {
      let won = false;
      let mult = 1;
      let callLabel = '';

      if (state.diceMode === 'table') {
        const bet = DICE_TABLE_BETS[state.diceTableBet];
        won = bet.test(d1, d2);
        mult = bet.mult;
        callLabel = bet.label;
      } else {
        const info = getSliderOdds(state.diceSliderDir, state.diceSliderTarget);
        won = state.diceSliderDir === 'over' ? sum > state.diceSliderTarget : sum < state.diceSliderTarget;
        mult = info.mult;
        callLabel = `${state.diceSliderDir === 'over' ? 'Over' : 'Under'} ${state.diceSliderTarget}`;
      }

      const payout = won ? Math.round(wager * mult) : 0;
      el.diceSumReadout.textContent = sum;
      el.dicePairReadout.textContent = `${d1} + ${d2} = ${sum}${d1 === d2 ? ' (Doubles!)' : ''}`;

      if (won) {
        state.bankroll += payout;
        SoundEngine.win();
        showBankrollDelta(payout - wager);
        setStatus(`Rolled ${d1} + ${d2} = ${sum}! ${callLabel} pays ${formatMoney(payout)}.`, 'win');
      } else {
        SoundEngine.loss();
        showBankrollDelta(-wager);
        setStatus(`Rolled ${d1} + ${d2} = ${sum}. ${callLabel} missed.`, 'loss');
      }

      recordRound({
        game: 'Dice Roll',
        call: callLabel,
        outcome: `${d1}+${d2} (${sum})`,
        wager,
        payout,
      });

      state.isBusy = false;
      renderBankroll();
      renderWagerAndCta();
    }, 1020);
  }

  /* ------------------------------------------------------------------------
     Tab Switching & Primary Action Dispatch
     ------------------------------------------------------------------------ */
  function switchGame(gameKey) {
    if (state.isBusy) return;
    if (state.hilo.active && gameKey !== 'cards') {
      setStatus('Finish or cash out your active Hi-Lo streak before changing tables.', 'push');
      return;
    }

    state.activeGame = gameKey;
    el.tabs.forEach((tab) => {
      const isMatch = tab.dataset.game === gameKey;
      tab.classList.toggle('is-active', isMatch);
      tab.setAttribute('aria-selected', String(isMatch));
    });

    Object.entries(el.panels).forEach(([key, panel]) => {
      const active = key === gameKey;
      panel.hidden = !active;
      panel.classList.toggle('is-active', active);
    });

    renderWagerAndCta();
  }

  function handlePrimaryPlay() {
    if (state.isBusy) return;
    if (state.activeGame === 'coin') {
      playCoinFlip();
    } else if (state.activeGame === 'cards') {
      if (state.cardMode === 'draw') {
        playInstantCardDraw();
      } else if (!state.hilo.active) {
        startHiloRound();
      }
    } else {
      playDiceRoll();
    }
  }

  /* ------------------------------------------------------------------------
     Event Listeners
     ------------------------------------------------------------------------ */
  el.tabs.forEach((tab) => {
    tab.addEventListener('click', () => switchGame(tab.dataset.game));
  });

  // Coin controls
  el.coinModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => setCoinMode(btn.dataset.coinMode));
  });

  el.coinBetTiles.forEach((tile) => {
    tile.addEventListener('click', () => {
      if (state.isBusy) return;
      const bet = tile.dataset.coinBet;
      const group = tile.closest('[role="radiogroup"]');
      group.querySelectorAll('.bet-tile').forEach((t) => {
        const selected = t === tile;
        t.classList.toggle('is-selected', selected);
        t.setAttribute('aria-checked', String(selected));
      });
      if (state.coinMode === 'single') state.coinBetSingle = bet;
      else state.coinBetDouble = bet;
      SoundEngine.chip();
      renderWagerAndCta();
    });
  });

  // Card controls
  el.cardModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => setCardMode(btn.dataset.cardMode));
  });

  el.cardDrawTiles.forEach((tile) => {
    tile.addEventListener('click', () => {
      if (state.isBusy) return;
      state.cardDrawBet = tile.dataset.cardBet;
      el.cardDrawTiles.forEach((t) => {
        const selected = t === tile;
        t.classList.toggle('is-selected', selected);
        t.setAttribute('aria-checked', String(selected));
      });
      SoundEngine.chip();
      renderWagerAndCta();
    });
  });

  el.btnReshuffle.addEventListener('click', () => {
    if (state.isBusy || state.hilo.active) return;
    state.deck = createShuffledDeck();
    el.shoeRemaining.textContent = state.deck.length;
    el.activeCard.classList.remove('is-flipped');
    SoundEngine.card();
    setStatus('Fresh 52-card shoe shuffled and cut.');
  });

  el.btnHiloHigher.addEventListener('click', () => guessHilo('higher'));
  el.btnHiloLower.addEventListener('click', () => guessHilo('lower'));
  el.btnHiloCashout.addEventListener('click', () => cashOutHilo());

  // Dice controls
  el.diceModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => setDiceMode(btn.dataset.diceMode));
  });

  el.diceBetTiles.forEach((tile) => {
    tile.addEventListener('click', () => {
      if (state.isBusy) return;
      state.diceTableBet = tile.dataset.diceBet;
      el.diceBetTiles.forEach((t) => {
        const selected = t === tile;
        t.classList.toggle('is-selected', selected);
        t.setAttribute('aria-checked', String(selected));
      });
      SoundEngine.chip();
      renderWagerAndCta();
    });
  });

  el.diceDirBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.isBusy) return;
      state.diceSliderDir = btn.dataset.diceDir;
      el.diceDirBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
      updateSliderDisplay();
      renderWagerAndCta();
    });
  });

  el.diceSlider.addEventListener('input', () => {
    state.diceSliderTarget = Number(el.diceSlider.value);
    updateSliderDisplay();
    renderWagerAndCta();
  });

  // Wager chips & quick buttons
  el.chips.forEach((chipBtn) => {
    chipBtn.addEventListener('click', () => {
      if (state.isBusy || state.hilo.active) return;
      const value = Number(chipBtn.dataset.chip);
      const next = Math.min(Math.max(state.bankroll, MIN_WAGER), state.wager + value);
      state.wager = next;
      SoundEngine.chip();
      renderWagerAndCta();
    });
  });

  el.wagerInput.addEventListener('input', () => {
    const val = Math.max(0, Math.round(Number(el.wagerInput.value) || 0));
    state.wager = val;
    const mult = getActiveMultiplier();
    el.payoutPreview.textContent = formatMoney(Math.round(val * mult));
  });

  el.btnWagerHalf.addEventListener('click', () => {
    if (state.isBusy || state.hilo.active) return;
    state.wager = Math.max(MIN_WAGER, Math.floor(state.wager / 2));
    SoundEngine.chip();
    renderWagerAndCta();
  });

  el.btnWagerDouble.addEventListener('click', () => {
    if (state.isBusy || state.hilo.active) return;
    state.wager = Math.min(Math.max(state.bankroll, MIN_WAGER), state.wager * 2);
    SoundEngine.chip();
    renderWagerAndCta();
  });

  el.btnWagerMax.addEventListener('click', () => {
    if (state.isBusy || state.hilo.active) return;
    state.wager = Math.max(MIN_WAGER, state.bankroll);
    SoundEngine.chip();
    renderWagerAndCta();
  });

  el.btnWagerClear.addEventListener('click', () => {
    if (state.isBusy || state.hilo.active) return;
    state.wager = Math.min(25, Math.max(MIN_WAGER, state.bankroll));
    SoundEngine.chip();
    renderWagerAndCta();
  });

  el.btnPrimaryPlay.addEventListener('click', handlePrimaryPlay);

  // Sound toggle
  el.btnSound.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    el.btnSound.classList.toggle('is-on', state.soundEnabled);
    el.btnSound.setAttribute('aria-pressed', String(state.soundEnabled));
    saveState();
    if (state.soundEnabled) SoundEngine.chip();
  });

  // Vault Refill Dialog
  el.btnRefill.addEventListener('click', () => {
    el.refillDialog.showModal();
  });

  el.btnClaim1000.addEventListener('click', () => {
    state.bankroll += 1000;
    saveState();
    renderBankroll();
    showBankrollDelta(1000);
    SoundEngine.win();
    setStatus('Added $1,000 in complimentary play chips to your bankroll.', 'win');
    el.refillDialog.close();
  });

  el.btnReset2500.addEventListener('click', () => {
    state.bankroll = STARTING_BANKROLL;
    state.wager = Math.min(state.wager, STARTING_BANKROLL);
    saveState();
    renderBankroll();
    renderWagerAndCta();
    SoundEngine.chip();
    setStatus('Play bankroll reset to $2,500.');
    el.refillDialog.close();
  });

  el.btnCloseDialog.addEventListener('click', () => {
    el.refillDialog.close();
  });

  el.refillDialog.addEventListener('click', (evt) => {
    if (evt.target === el.refillDialog) el.refillDialog.close();
  });

  // Reset stats
  el.btnClearLedger.addEventListener('click', () => {
    state.stats = { rounds: 0, wins: 0, net: 0, bestWin: 0 };
    state.history = [];
    state.coinStreak = 0;
    el.coinStreak.textContent = '0';
    saveState();
    renderStatsAndHistory();
    setStatus('House ledger cleared.');
  });

  // Spacebar shortcut for fast play
  document.addEventListener('keydown', (evt) => {
    if (evt.code !== 'Space') return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'BUTTON' || tag === 'TEXTAREA' || el.refillDialog.open) return;
    evt.preventDefault();
    handlePrimaryPlay();
  });

  /* ------------------------------------------------------------------------
     Initial Hydration
     ------------------------------------------------------------------------ */
  function init() {
    el.btnSound.classList.toggle('is-on', state.soundEnabled);
    el.btnSound.setAttribute('aria-pressed', String(state.soundEnabled));
    applyDieOrientation(0, 3, false);
    applyDieOrientation(1, 4, false);
    updateSliderDisplay();
    renderBankroll();
    renderWagerAndCta();
    renderStatsAndHistory();
  }

  init();
})();
