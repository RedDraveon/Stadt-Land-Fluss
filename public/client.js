(() => {
  const COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4',
                  '#3b82f6', '#8b5cf6', '#ec4899', '#64748b', '#0f766e'];
  const MAX_CATEGORIES = 6;
  const ALPHABET_DISPLAY = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

  const state = {
    ws: null,
    playerId: null,
    isHost: false,
    roomCode: null,
    pendingMode: null, // 'create' | 'join'
    pendingJoinCode: '',
    name: '',
    color: COLORS[Math.floor(Math.random() * COLORS.length)],
    categories: [],
    players: [],
    submittedThisRound: false,
    gameTimerInterval: null,
    letterRouletteInterval: null
  };

  const $ = (id) => document.getElementById(id);

  function showScreen(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    $(id).classList.add('active');
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toast.classList.remove('show'), 3500);
  }

  function clearChildren(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function initials(name) {
    return (name.trim()[0] || '?').toUpperCase();
  }

  function makeMiniAvatar(name, color) {
    const div = document.createElement('div');
    div.className = 'mini-avatar';
    div.style.background = color;
    div.textContent = initials(name);
    return div;
  }

  // ---------- Home ----------
  $('btn-create').addEventListener('click', () => {
    state.pendingMode = 'create';
    $('profile-title').textContent = 'Server erstellen — Dein Profil';
    $('btn-profile-submit').textContent = 'Server erstellen';
    showScreen('screen-profile');
  });

  $('btn-join').addEventListener('click', () => {
    $('input-code').value = '';
    showScreen('screen-join-code');
  });

  document.querySelectorAll('[data-back]').forEach(btn => {
    btn.addEventListener('click', () => showScreen(btn.dataset.back));
  });

  // ---------- Join code ----------
  $('btn-code-next').addEventListener('click', async () => {
    const code = $('input-code').value.trim().toUpperCase();
    if (code.length !== 6) {
      showToast('Bitte einen 6-stelligen Code eingeben.');
      return;
    }

    const btn = $('btn-code-next');
    btn.disabled = true;
    btn.textContent = 'Prüfe…';
    try {
      const res = await fetch(`/api/room/${encodeURIComponent(code)}`);
      const data = await res.json();
      if (!data.exists) {
        showToast('Kein Server mit diesem Code gefunden.');
        return;
      }
      if (!data.joinable) {
        showToast('Dieses Spiel läuft bereits und kann nicht mehr betreten werden.');
        return;
      }
      state.pendingMode = 'join';
      state.pendingJoinCode = code;
      $('profile-title').textContent = 'Server beitreten — Dein Profil';
      $('btn-profile-submit').textContent = 'Beitreten';
      showScreen('screen-profile');
    } catch (err) {
      showToast('Server nicht erreichbar. Läuft die Seite über http://localhost:3000?');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Weiter';
    }
  });
  $('input-code').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btn-code-next').click();
  });

  // ---------- Profile ----------
  function renderSwatches() {
    const container = $('color-swatches');
    clearChildren(container);
    COLORS.forEach(color => {
      const sw = document.createElement('div');
      sw.className = 'swatch' + (color === state.color ? ' selected' : '');
      sw.style.background = color;
      sw.addEventListener('click', () => {
        state.color = color;
        renderSwatches();
        updateAvatarPreview();
      });
      container.appendChild(sw);
    });
  }

  function updateAvatarPreview() {
    const circle = $('avatar-circle');
    circle.style.background = state.color;
    circle.textContent = initials($('input-name').value || '?');
  }

  $('input-name').addEventListener('input', updateAvatarPreview);

  $('btn-profile-back').addEventListener('click', () => {
    showScreen(state.pendingMode === 'join' ? 'screen-join-code' : 'screen-home');
  });

  $('btn-profile-submit').addEventListener('click', () => {
    const name = $('input-name').value.trim();
    if (!name) {
      showToast('Bitte einen Namen eingeben.');
      return;
    }
    state.name = name.slice(0, 20);
    const btn = $('btn-profile-submit');
    btn.disabled = true;
    const originalLabel = btn.textContent;
    connectAndEnter(() => {
      btn.disabled = false;
      btn.textContent = originalLabel;
    });
  });

  renderSwatches();
  updateAvatarPreview();

  // ---------- WebSocket ----------
  function connectAndEnter(onSettled) {
    if (!location.host) {
      showToast('Diese Seite muss über http://localhost:3000 aufgerufen werden, nicht als lokale Datei.');
      if (onSettled) onSettled();
      return;
    }

    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}`);
    state.ws = ws;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      if (onSettled) onSettled();
    };

    // If the connection doesn't confirm within a few seconds, stop spinning and tell the user.
    const connectTimeout = setTimeout(() => {
      if (!state.roomCode) {
        showToast('Verbindung zum Server dauert zu lange. Läuft der Server (node server.js)?');
        settle();
      }
    }, 6000);

    ws.addEventListener('open', () => {
      if (state.pendingMode === 'create') {
        ws.send(JSON.stringify({ type: 'create_room', name: state.name, color: state.color }));
      } else {
        ws.send(JSON.stringify({
          type: 'join_room',
          code: state.pendingJoinCode,
          name: state.name,
          color: state.color
        }));
      }
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'room_created' || msg.type === 'joined' || msg.type === 'error') {
        clearTimeout(connectTimeout);
        settle();
      }
      handleServerMessage(msg);
    });

    ws.addEventListener('error', () => {
      showToast('Verbindung zum Server fehlgeschlagen.');
      clearTimeout(connectTimeout);
      settle();
    });

    ws.addEventListener('close', () => {
      clearTimeout(connectTimeout);
      settle();
      if (state.roomCode) {
        showToast('Verbindung zum Server verloren.');
        resetToHome();
      }
    });
  }

  function send(msg) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(msg));
    }
  }

  function handleServerMessage(msg) {
    switch (msg.type) {
      case 'room_created':
      case 'joined':
        state.playerId = msg.playerId;
        state.isHost = msg.isHost;
        state.roomCode = msg.code;
        $('lobby-code').textContent = msg.code;
        renderLobbyForRole();
        showScreen('screen-lobby');
        break;
      case 'error':
        showToast(msg.message);
        break;
      case 'room_closed':
        showToast('Der Raum wurde geschlossen.');
        resetToHome();
        break;
      case 'categories_update':
        state.categories = msg.categories;
        renderCategoryList();
        break;
      case 'player_list':
        state.players = msg.players;
        renderPlayerList();
        updateStartButtonState();
        break;
      case 'countdown_start':
        $('countdown-round').textContent = `Runde ${msg.round} / ${msg.totalRounds}`;
        showScreen('screen-countdown');
        playCountdown();
        break;
      case 'round_letter':
        $('letter-round').textContent = `Runde ${msg.round} / ${msg.totalRounds}`;
        showScreen('screen-letter');
        playLetterRoulette(msg.letter, msg.rouletteMs);
        break;
      case 'round_start':
        state.submittedThisRound = false;
        setupGameScreen(msg);
        showScreen('screen-game');
        break;
      case 'answers_received':
        $('btn-finish-round').disabled = true;
        $('btn-finish-round').textContent = 'Warte auf andere Spieler…';
        break;
      case 'round_results':
        renderResults(msg);
        showScreen('screen-results');
        break;
      case 'game_over':
        renderRanking(msg.ranking);
        showScreen('screen-ranking');
        break;
    }
  }

  // ---------- Lobby ----------
  function renderLobbyForRole() {
    if (state.isHost) {
      $('category-add-form').classList.remove('hidden');
      $('category-readonly-hint').classList.add('hidden');
      $('btn-start-game').classList.remove('hidden');
      $('lobby-wait-hint').classList.add('hidden');
    } else {
      $('category-add-form').classList.add('hidden');
      $('category-readonly-hint').classList.remove('hidden');
      $('btn-start-game').classList.add('hidden');
      $('lobby-wait-hint').classList.remove('hidden');
    }
    renderCategoryList();
  }

  function renderCategoryList() {
    const list = $('category-list');
    clearChildren(list);
    state.categories.forEach((cat, idx) => {
      const row = document.createElement('div');
      row.className = 'category-item';

      const info = document.createElement('div');
      info.className = 'cat-info';
      const strong = document.createElement('strong');
      strong.textContent = cat.name;
      info.appendChild(strong);
      row.appendChild(info);

      if (state.isHost) {
        const removeBtn = document.createElement('button');
        removeBtn.className = 'category-remove';
        removeBtn.textContent = '✕';
        removeBtn.addEventListener('click', () => {
          if (state.categories.length <= 1) {
            showToast('Mindestens eine Kategorie wird benötigt.');
            return;
          }
          state.categories.splice(idx, 1);
          sendCategoryUpdate();
        });
        row.appendChild(removeBtn);
      }
      list.appendChild(row);
    });

    const atMax = state.categories.length >= MAX_CATEGORIES;
    $('category-max-hint').classList.toggle('hidden', !(atMax && state.isHost));
    $('category-add-form').classList.toggle('hidden', !state.isHost || atMax);
  }

  function sendCategoryUpdate() {
    send({ type: 'update_categories', categories: state.categories });
  }

  $('btn-add-category').addEventListener('click', () => {
    const name = $('cat-name-input').value.trim();
    if (!name) {
      showToast('Bitte einen Kategorienamen eingeben.');
      return;
    }
    if (state.categories.length >= MAX_CATEGORIES) return;
    state.categories.push({ name: name.slice(0, 24) });
    $('cat-name-input').value = '';
    sendCategoryUpdate();
  });

  function renderPlayerList() {
    const list = $('player-list');
    clearChildren(list);
    state.players.forEach(p => {
      const row = document.createElement('div');
      row.className = 'player-item';
      row.appendChild(makeMiniAvatar(p.name, p.color));
      const nameSpan = document.createElement('span');
      nameSpan.className = 'player-name';
      nameSpan.textContent = p.name;
      row.appendChild(nameSpan);
      if (p.isHost) {
        const crown = document.createElement('span');
        crown.className = 'crown';
        crown.textContent = '★';
        row.appendChild(crown);
      }
      list.appendChild(row);
    });
  }

  function updateStartButtonState() {
    if (!state.isHost) return;
    const enough = state.players.length >= 2;
    $('btn-start-game').disabled = !enough;
    $('lobby-min-hint').classList.toggle('hidden', enough);
  }

  $('btn-start-game').addEventListener('click', () => {
    send({ type: 'start_game' });
  });

  // ---------- Countdown ----------
  function playCountdown() {
    const el = $('countdown-number');
    let n = 3;
    el.textContent = n;
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
    clearInterval(playCountdown._iv);
    playCountdown._iv = setInterval(() => {
      n -= 1;
      if (n <= 0) {
        clearInterval(playCountdown._iv);
        return;
      }
      el.textContent = n;
      el.style.animation = 'none';
      void el.offsetWidth;
      el.style.animation = '';
    }, 1000);
  }

  // ---------- Letter roulette ----------
  function playLetterRoulette(finalLetter, rouletteMs) {
    const el = $('letter-display');
    el.classList.remove('settled');
    clearInterval(state.letterRouletteInterval);
    let elapsed = 0;
    const step = 70;
    state.letterRouletteInterval = setInterval(() => {
      el.textContent = ALPHABET_DISPLAY[Math.floor(Math.random() * ALPHABET_DISPLAY.length)];
      elapsed += step;
      if (elapsed >= rouletteMs) {
        clearInterval(state.letterRouletteInterval);
        el.textContent = finalLetter;
        el.classList.add('settled');
      }
    }, step);
  }

  // ---------- Game screen ----------
  function setupGameScreen(msg) {
    $('game-letter').textContent = msg.letter;
    $('game-round').textContent = `Runde ${msg.round} / ${msg.totalRounds}`;
    state.categories = msg.categories;

    const hue = msg.bgHue;
    document.documentElement.style.setProperty('--dyn-a', `hsl(${hue}, 70%, 55%)`);
    document.documentElement.style.setProperty('--dyn-b', `hsl(${(hue + 100) % 360}, 70%, 45%)`);

    const container = $('game-categories');
    clearChildren(container);
    msg.categories.forEach(cat => {
      const field = document.createElement('div');
      field.className = 'game-cat-field';

      const label = document.createElement('label');
      label.textContent = cat.name;
      const input = document.createElement('input');
      input.type = 'text';
      input.autocomplete = 'off';
      input.dataset.category = cat.name;
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') $('btn-finish-round').click();
      });

      field.appendChild(label);
      field.appendChild(input);
      container.appendChild(field);
    });

    const finishBtn = $('btn-finish-round');
    finishBtn.disabled = false;
    finishBtn.textContent = 'Fertig';

    startGameTimer(msg.duration);
  }

  function startGameTimer(durationMs) {
    const bar = $('timer-bar');
    const text = $('timer-text');
    const startTime = Date.now();
    clearInterval(state.gameTimerInterval);
    bar.style.width = '100%';
    state.gameTimerInterval = setInterval(() => {
      const elapsed = Date.now() - startTime;
      const remaining = Math.max(0, durationMs - elapsed);
      const pct = Math.max(0, 100 * (remaining / durationMs));
      bar.style.width = pct + '%';
      text.textContent = Math.ceil(remaining / 1000) + 's';
      if (remaining <= 0) {
        clearInterval(state.gameTimerInterval);
        submitAnswers();
      }
    }, 200);
  }

  function submitAnswers() {
    if (state.submittedThisRound) return;
    state.submittedThisRound = true;
    clearInterval(state.gameTimerInterval);
    const answers = {};
    document.querySelectorAll('#game-categories input').forEach(input => {
      answers[input.dataset.category] = input.value;
    });
    send({ type: 'submit_answers', answers });
    $('btn-finish-round').disabled = true;
    $('btn-finish-round').textContent = 'Warte auf andere Spieler…';
  }

  $('btn-finish-round').addEventListener('click', submitAnswers);

  // ---------- Results ----------
  function renderResults(msg) {
    $('results-round').textContent = `Runde ${msg.round} / 5 — Buchstabe „${msg.letter}“`;
    const list = $('results-list');
    clearChildren(list);
    msg.breakdown.forEach(item => {
      const row = document.createElement('div');
      row.className = 'result-row';

      const cat = document.createElement('span');
      cat.className = 'r-cat';
      cat.textContent = item.category;

      const answer = document.createElement('span');
      answer.className = 'r-answer';
      answer.textContent = item.answer || '(leer)';

      const badge = document.createElement('span');
      badge.className = `points-badge points-${item.points}`;
      badge.textContent = `${item.points} P`;

      row.appendChild(cat);
      row.appendChild(answer);
      row.appendChild(badge);
      list.appendChild(row);
    });
    $('results-round-total').textContent = msg.roundTotal;
    $('results-game-total').textContent = msg.gameTotal;
  }

  // ---------- Ranking ----------
  function renderRanking(ranking) {
    const list = $('ranking-list');
    clearChildren(list);
    const medalClass = ['gold', 'silver', 'bronze'];
    ranking.forEach((p, idx) => {
      const row = document.createElement('div');
      row.className = 'rank-row' + (medalClass[idx] ? ' ' + medalClass[idx] : '');

      const num = document.createElement('span');
      num.className = 'rank-num';
      num.textContent = `${idx + 1}.`;

      const avatar = makeMiniAvatar(p.name, p.color);

      const name = document.createElement('span');
      name.className = 'rank-name';
      name.textContent = p.name;

      const score = document.createElement('span');
      score.className = 'rank-score';
      score.textContent = `${p.score} P`;

      row.appendChild(num);
      row.appendChild(avatar);
      row.appendChild(name);
      row.appendChild(score);
      list.appendChild(row);
    });
  }

  $('btn-leave').addEventListener('click', () => {
    send({ type: 'leave' });
    if (state.ws) state.ws.close();
    resetToHome();
  });

  function resetToHome() {
    state.playerId = null;
    state.isHost = false;
    state.roomCode = null;
    state.categories = [];
    state.players = [];
    state.ws = null;
    showScreen('screen-home');
  }
})();
