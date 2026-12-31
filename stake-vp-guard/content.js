(() => {
  if (window.innerWidth < 200 || window.innerHeight < 200) return;
  console.log('[VP Guard v2.0] Active on:', window.location.href);

  // =========================================================================
  // 1. DOM SELECTORS, SUIT DETECTION & ROCK-SOLID HOLD TRACKING
  // =========================================================================
  const svgSuitMap = new Map();
  const SUIT_SYMBOLS = ['♠', '♥', '♦', '♣'];

  // Current 5-card hand and hold bitmask (bits 0..4)
  let holdMask = 0;
  let cachedHandCards = [];

  function detectSuit(el) {
    const html = el.innerHTML.toLowerCase();
    const text = (el.innerText || '').toLowerCase();

    if (text.includes('♠') || html.includes('spade') || html.includes('spades')) return 0;
    if (text.includes('♥') || html.includes('heart') || html.includes('hearts')) return 1;
    if (text.includes('♦') || html.includes('diamond') || html.includes('diamonds')) return 2;
    if (text.includes('♣') || html.includes('club') || html.includes('clubs')) return 3;

    const svgs = Array.from(el.querySelectorAll('svg'));
    for (const svg of svgs) {
      const sig = Array.from(svg.querySelectorAll('path, polygon, circle, rect, use'))
        .map(p => (p.getAttribute('d') || p.getAttribute('points') || p.getAttribute('href') || p.getAttribute('xlink:href') || '').trim())
        .filter(Boolean)
        .join('|') || svg.innerHTML.trim();

      if (sig.length > 3) {
        if (!svgSuitMap.has(sig)) {
          svgSuitMap.set(sig, svgSuitMap.size % 4);
        }
        return svgSuitMap.get(sig);
      }
    }

    const img = el.querySelector('img');
    if (img && img.src) {
      if (!svgSuitMap.has(img.src)) {
        svgSuitMap.set(img.src, svgSuitMap.size % 4);
      }
      return svgSuitMap.get(img.src);
    }

    return null;
  }

  function findCardRoot(el) {
    let curr = el;
    const baseWidth = Math.max(el.getBoundingClientRect().width, 40);
    while (curr.parentElement && curr.parentElement !== document.body) {
      const parent = curr.parentElement;
      const pRect = parent.getBoundingClientRect();
      if (pRect.width > Math.max(baseWidth * 2.2, 240)) {
        return curr;
      }
      curr = parent;
    }
    return curr;
  }

  // Find the tightest visible painted card face box inside a card wrapper
  function findVisibleCardBox(el) {
    // Look for the element in the card subtree that actually paints the white/colored card background & rounded border
    const candidates = [el, ...Array.from(el.querySelectorAll('*'))].filter(node => {
      const r = node.getBoundingClientRect();
      if (r.width < 35 || r.height < 55) return false;
      const s = window.getComputedStyle(node);
      const hasBg = s.backgroundColor && s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent';
      const hasRadius = parseFloat(s.borderRadius) > 0;
      return hasBg && hasRadius;
    });

    if (candidates.length > 0) {
      // Pick the painted rounded card element with the tightest width
      candidates.sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width);
      return candidates[0];
    }

    const btn = el.tagName === 'BUTTON' ? el : (el.querySelector('button') || el.closest('button'));
    if (btn && btn.getBoundingClientRect().width < 220) {
      return btn;
    }

    return el;
  }

  function getCards() {
    const allCandidates = Array.from(document.querySelectorAll(
      '[data-testid*="card"], [data-test*="card"], .card-wrap, [class*="card"], [class*="Card"], button[class*="hand"], [class*="hand"] > *'
    ));

    const rankRegex = /^(10|[2-9JQKA])(\b|\s|[♠♥♦♣]|hold|held|$)/i;
    const cardEls = allCandidates.filter(el => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 40) return false;
      const txt = (el.innerText || '').trim().replace(/\s+/g, ' ');
      return txt.length > 0 && txt.length <= 20 && rankRegex.test(txt);
    });

    const uniqueCards = cardEls.filter(el => !cardEls.some(other => other !== el && other.contains(el))).slice(0, 5);
    uniqueCards.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);

    const rankMap = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14 };

    const rawCards = uniqueCards.map((el, index) => {
      const cardRoot = findCardRoot(el);
      const visibleBox = findVisibleCardBox(cardRoot);
      const fullText = (cardRoot.innerText || el.innerText || '').toUpperCase();
      const rankMatch = fullText.match(/(10|[2-9JQKA])/);
      const rankStr = rankMatch ? rankMatch[1] : null;
      const suit = detectSuit(cardRoot);

      return {
        index,
        el: cardRoot,
        faceEl: visibleBox,
        rankStr,
        rank: rankStr ? rankMap[rankStr] : null,
        suit,
        isHeld: Boolean(holdMask & (1 << index))
      };
    });

    if (rawCards.length === 5 && rawCards.every(c => c.rank && c.suit !== null)) {
      cachedHandCards = rawCards;
    }

    return rawCards;
  }

  // Only return true during the Draw phase when the button explicitly says "Deal" or "Draw"
  // (Never match "Play", "Bet", or any other button on the page!)
  function isDealOrDrawButton(target) {
    if (!target || !target.closest) return false;
    const btn = target.closest('button, [role="button"]');
    if (!btn) return false;

    const txt = (btn.innerText || '').trim().toLowerCase();
    return txt === 'deal' || txt === 'draw';
  }

  function isNewRoundButton(target) {
    if (!target || !target.closest) return false;
    const btn = target.closest('button, [role="button"]');
    if (!btn) return false;

    const txt = (btn.innerText || '').trim().toLowerCase();
    return txt === 'play' || txt === 'bet';
  }

  // Track card clicks using the `click` event and cached card horizontal positions
  window.addEventListener('click', (e) => {
    // Ignore synthetic clicks dispatched by our own 1-5 / Enter keyboard shortcuts
    if (!e.isTrusted) return;

    if (isNewRoundButton(e.target)) {
      // Starting a brand new round ("Play" / "Bet"): reset holdMask and hide HUD
      holdMask = 0;
      clearFeedback(cachedHandCards);
      // Refresh cached cards once the new hand deals
      setTimeout(() => { getCards(); }, 350);
      return;
    }

    if (isDealOrDrawButton(e.target)) return;

    // Only track card clicks when the Deal/Draw button is currently on screen (i.e. during the Hold phase)
    const isHoldPhaseActive = Array.from(document.querySelectorAll('button')).some(b => {
      const t = (b.innerText || '').trim().toLowerCase();
      return t === 'deal' || t === 'draw';
    });
    if (!isHoldPhaseActive) return;

    const cards = cachedHandCards.length === 5 ? cachedHandCards : getCards();
    if (cards.length !== 5) return;

    // Require that the clicked element actually has `cursor: pointer` (clickable card)
    // AND lies strictly within the visible card face box (`c.faceEl`)
    const cursor = window.getComputedStyle(e.target).cursor;
    if (cursor !== 'pointer') return;

    const x = e.clientX;
    const y = e.clientY;
    const clickedIdx = cards.findIndex(c => {
      if (!c.faceEl.contains(e.target) && !e.target.contains(c.faceEl)) return false;
      const r = c.faceEl.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    });

    if (clickedIdx !== -1) {
      holdMask ^= (1 << clickedIdx);
      console.log('[VP Guard] Toggled card', clickedIdx + 1, 'Hold mask:', holdMask.toString(2));

      const hud = document.getElementById('vp-guard-hud');
      if (hud && hud.style.display === 'block') {
        const updatedCards = getCards();
        const { bestMask, bestEV } = findBestHold(updatedCards);
        showBlockedFeedback(updatedCards, holdMask, bestMask, bestEV);
      }
    }
  }, true);

  // =========================================================================
  // 2. EXACT COMBINATORIAL EV SOLVER (Stake 800/60/22/9/6/4/3/2/1 Paytable)
  // =========================================================================
  const PAYTABLE = {
    ROYAL_FLUSH: 800,
    STRAIGHT_FLUSH: 60,
    FOUR_OF_A_KIND: 22,
    FULL_HOUSE: 9,
    FLUSH: 6,
    STRAIGHT: 4,
    THREE_OF_A_KIND: 3,
    TWO_PAIR: 2,
    JACKS_OR_BETTER: 1,
    NOTHING: 0
  };

  function evaluate5(c0, c1, c2, c3, c4) {
    const r = [c0.rank, c1.rank, c2.rank, c3.rank, c4.rank].sort((a, b) => a - b);
    const isFlush = (c0.suit === c1.suit && c1.suit === c2.suit && c2.suit === c3.suit && c3.suit === c4.suit);
    const isStraight = (r[4] - r[0] === 4 && r[0] !== r[1] && r[1] !== r[2] && r[2] !== r[3] && r[3] !== r[4]) ||
                       (r[0] === 2 && r[1] === 3 && r[2] === 4 && r[3] === 5 && r[4] === 14);

    if (isFlush && isStraight) {
      return (r[0] === 10 && r[4] === 14) ? PAYTABLE.ROYAL_FLUSH : PAYTABLE.STRAIGHT_FLUSH;
    }

    if (r[0] === r[3] || r[1] === r[4]) return PAYTABLE.FOUR_OF_A_KIND;
    if ((r[0] === r[2] && r[3] === r[4]) || (r[0] === r[1] && r[2] === r[4])) return PAYTABLE.FULL_HOUSE;
    if (isFlush) return PAYTABLE.FLUSH;
    if (isStraight) return PAYTABLE.STRAIGHT;
    if (r[0] === r[2] || r[1] === r[3] || r[2] === r[4]) return PAYTABLE.THREE_OF_A_KIND;

    let pairs = 0;
    let highPair = false;
    for (let i = 0; i < 4; i++) {
      if (r[i] === r[i + 1]) {
        pairs++;
        if (r[i] >= 11) highPair = true;
        i++;
      }
    }
    if (pairs === 2) return PAYTABLE.TWO_PAIR;
    if (pairs === 1 && highPair) return PAYTABLE.JACKS_OR_BETTER;
    return PAYTABLE.NOTHING;
  }

  let lastHandKey = '';
  let cachedResult = null;

  function findBestHold(hand) {
    const key = hand.map(c => `${c.rank}:${c.suit}`).join(',');
    if (key === lastHandKey && cachedResult) return cachedResult;

    const deck = [];
    for (let rank = 2; rank <= 14; rank++) {
      for (let suit = 0; suit < 4; suit++) {
        if (!hand.some(c => c.rank === rank && c.suit === suit)) {
          deck.push({ rank, suit });
        }
      }
    }

    let bestMask = 0;
    let bestEV = -1;

    for (let mask = 0; mask < 32; mask++) {
      const held = [];
      for (let i = 0; i < 5; i++) {
        if (mask & (1 << i)) held.push(hand[i]);
      }

      const need = 5 - held.length;
      let totalPay = 0;
      let combos = 0;

      if (need === 0) {
        totalPay = evaluate5(held[0], held[1], held[2], held[3], held[4]);
        combos = 1;
      } else if (need === 1) {
        for (let a = 0; a < 47; a++) {
          totalPay += evaluate5(held[0], held[1], held[2], held[3], deck[a]);
          combos++;
        }
      } else if (need === 2) {
        for (let a = 0; a < 46; a++) {
          for (let b = a + 1; b < 47; b++) {
            totalPay += evaluate5(held[0], held[1], held[2], deck[a], deck[b]);
            combos++;
          }
        }
      } else if (need === 3) {
        for (let a = 0; a < 45; a++) {
          for (let b = a + 1; b < 46; b++) {
            for (let c = b + 1; c < 47; c++) {
              totalPay += evaluate5(held[0], held[1], deck[a], deck[b], deck[c]);
              combos++;
            }
          }
        }
      } else if (need === 4) {
        for (let a = 0; a < 44; a++) {
          for (let b = a + 1; b < 45; b++) {
            for (let c = b + 1; c < 46; c++) {
              for (let d = c + 1; d < 47; d++) {
                totalPay += evaluate5(held[0], deck[a], deck[b], deck[c], deck[d]);
                combos++;
              }
            }
          }
        }
      } else {
        totalPay = 0.3597;
        combos = 1;
      }

      const ev = totalPay / combos;
      if (ev > bestEV) {
        bestEV = ev;
        bestMask = mask;
      }
    }

    lastHandKey = key;
    cachedResult = { bestMask, bestEV };
    return cachedResult;
  }

  // =========================================================================
  // 3. BLOCK ALERT HUD (Only shown AFTER a blocked suboptimal Deal click!)
  // =========================================================================
  function clearFeedback(cards) {
    const hud = document.getElementById('vp-guard-hud');
    if (hud) hud.style.display = 'none';
    if (cards) {
      cards.forEach(c => {
        if (c.el) c.el.style.outline = 'none';
        if (c.faceEl) c.faceEl.style.outline = 'none';
      });
    }
  }

  function showBlockedFeedback(cards, userMask, bestMask, bestEV) {
    let hud = document.getElementById('vp-guard-hud');
    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'vp-guard-hud';
      Object.assign(hud.style, {
        position: 'fixed', bottom: '20px', right: '20px', zIndex: '2147483647',
        background: 'rgba(15, 33, 46, 0.98)', color: '#fff', border: '2px solid #ff5252',
        padding: '14px 18px', borderRadius: '10px', fontFamily: 'monospace',
        fontSize: '13px', lineHeight: '1.4', boxShadow: '0 8px 24px rgba(0,0,0,0.7)',
        maxWidth: '420px', transition: 'transform 0.15s ease'
      });
      document.body.appendChild(hud);
    }

    const isFixed = userMask === bestMask;
    hud.style.borderColor = isFixed ? '#00e676' : '#ff5252';

    const cardBadges = cards.map((c, i) => {
      const shouldHold = Boolean(bestMask & (1 << i));
      const bg = shouldHold ? '#00e676' : '#2f4553';
      const fg = shouldHold ? '#000' : '#b1bad3';
      return `<span style="display:inline-block;padding:3px 7px;margin-right:4px;border-radius:4px;background:${bg};color:${fg};font-weight:bold;">
        ${c.rankStr}${SUIT_SYMBOLS[c.suit]}${shouldHold ? ' HOLD' : ''}
      </span>`;
    }).join('');

    const userHeldNames = cards.filter((_, i) => userMask & (1 << i)).map(c => `${c.rankStr}${SUIT_SYMBOLS[c.suit]}`).join(' ') || 'None';

    cards.forEach((c, i) => {
      const shouldHold = Boolean(bestMask & (1 << i));
      c.faceEl.style.outline = shouldHold ? '4px solid #00e676' : (c.isHeld ? '4px solid #ff5252' : 'none');
    });

    hud.innerHTML = `
      <div style="font-weight:bold;color:${isFixed ? '#00e676' : '#ff5252'};font-size:14px;">
        ${isFixed ? '✅ Ready! Click Deal Again' : '🛑 Suboptimal Hold Blocked!'}
      </div>
      <div style="margin-top:4px;color:#b1bad3;">
        You Held: <strong style="color:#fff;">${userHeldNames}</strong> | Optimal EV: <strong style="color:#00e676;">${bestEV.toFixed(4)}x</strong>
      </div>
      <div style="margin-top:8px;">${cardBadges}</div>
    `;
    hud.style.display = 'block';
  }

  let lastInterceptDecision = null;
  let lastInterceptTime = 0;

  function isTypingInInput(e) {
    const t = e.target;
    if (!t) return false;
    const tag = (t.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
  }

  // Keyboard shortcuts: 1-5 to toggle holding cards 1-5, Enter to Deal / Play
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted || e.repeat || isTypingInInput(e)) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;

    // Keys 1 - 5: Toggle Hold on Card 1 - 5
    if (e.key >= '1' && e.key <= '5') {
      const dealBtn = Array.from(document.querySelectorAll('button')).find(b => {
        const t = (b.innerText || '').trim().toLowerCase();
        return t === 'deal' || t === 'draw';
      });
      if (!dealBtn) return;

      const cards = cachedHandCards.length === 5 ? cachedHandCards : getCards();
      if (cards.length !== 5) return;

      e.preventDefault();
      e.stopPropagation();

      const idx = parseInt(e.key, 10) - 1;
      const card = cards[idx];
      if (!card) return;

      // Click the actual card element so Stake toggles its hold state on screen
      const clickTarget = card.faceEl.closest('button') || card.el.querySelector('button') || card.faceEl;
      clickTarget.click();

      holdMask ^= (1 << idx);
      console.log('[VP Guard] Key', e.key, 'toggled card', idx + 1, 'Hold mask:', holdMask.toString(2));

      const hud = document.getElementById('vp-guard-hud');
      if (hud && hud.style.display === 'block') {
        const updatedCards = getCards();
        const { bestMask, bestEV } = findBestHold(updatedCards);
        showBlockedFeedback(updatedCards, holdMask, bestMask, bestEV);
      }
      return;
    }

    // Enter key: Trigger Deal/Draw (with EV guard check) or Play/Bet (to start next round)
    if (e.key === 'Enter') {
      const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
      const dealBtn = buttons.find(b => {
        const t = (b.innerText || '').trim().toLowerCase();
        return t === 'deal' || t === 'draw';
      });

      if (dealBtn) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        const cards = getCards();
        const validCards = cards.length === 5 && cards.every(c => c.rank !== null && c.suit !== null);
        if (validCards) {
          const userMask = holdMask;
          const { bestMask, bestEV } = findBestHold(cards);
          if (userMask !== bestMask) {
            showBlockedFeedback(cards, userMask, bestMask, bestEV);
            return;
          }
          clearFeedback(cards);
          holdMask = 0;
        }
        dealBtn.click();
        return;
      }

      const playBtn = buttons.find(b => {
        const t = (b.innerText || '').trim().toLowerCase();
        return t === 'play' || t === 'bet';
      });
      if (playBtn) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        holdMask = 0;
        clearFeedback(cachedHandCards);
        playBtn.click();
        setTimeout(() => { getCards(); }, 350);
      }
    }
  }, true);

  function handleIntercept(e) {
    if (!e.isTrusted) return;
    if (!isDealOrDrawButton(e.target)) return;

    const now = Date.now();
    if (now - lastInterceptTime > 250 || e.type === 'pointerdown') {
      const cards = getCards();
      const validCards = cards.length === 5 && cards.every(c => c.rank !== null && c.suit !== null);
      if (!validCards) {
        lastInterceptDecision = { block: false };
      } else {
        const userMask = holdMask;
        const { bestMask, bestEV } = findBestHold(cards);
        const block = userMask !== bestMask;
        lastInterceptDecision = { block, cards, userMask, bestMask, bestEV };
      }
      lastInterceptTime = now;
    }

    if (lastInterceptDecision && lastInterceptDecision.block) {
      e.stopImmediatePropagation();
      e.stopPropagation();
      e.preventDefault();
      const { cards, userMask, bestMask, bestEV } = lastInterceptDecision;
      showBlockedFeedback(cards, userMask, bestMask, bestEV);
      return false;
    } else if (lastInterceptDecision && lastInterceptDecision.cards) {
      clearFeedback(lastInterceptDecision.cards);
      holdMask = 0;
    }
  }

  ['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(evt => {
    window.addEventListener(evt, handleIntercept, true);
  });
})();
