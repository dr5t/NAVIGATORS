(function () {
  document.documentElement.classList.add('js-anim');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isTouchDevice = window.matchMedia('(hover: none), (pointer: coarse)').matches;

  const preloader = document.getElementById('preloader');
  let preloaderFinished = false;

  function finishPreloader() {
    if (preloaderFinished) return;
    preloaderFinished = true;
    document.body.classList.remove('is-locked');
    document.body.classList.add('site-ready');
    if (preloader) preloader.classList.add('is-done');
  }

  function startStaircaseExit() {
    if (preloaderFinished || !preloader) {
      finishPreloader();
      return;
    }
    preloader.classList.add('is-leaving');
    window.setTimeout(() => {
      document.body.classList.add('site-ready');
    }, 280);
    window.setTimeout(() => {
      finishPreloader();
    }, 880);
  }

  function preloadImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = resolve;
      img.onerror = resolve;
      img.src = src;
    });
  }

  if (reducedMotion || !preloader) {
    finishPreloader();
  } else {
    const fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready.catch(() => {}) : Promise.resolve();
    const criticalAssets = Promise.all([
      fontsReady,
      preloadImage('./assets/logo.webp'),
      preloadImage('./assets/photos/mountain-road.webp')
    ]);
    const minHold = new Promise((resolve) => window.setTimeout(resolve, 280));
    const maxTimeout = window.setTimeout(startStaircaseExit, 1500);
    Promise.all([criticalAssets, minHold]).then(() => {
      window.clearTimeout(maxTimeout);
      startStaircaseExit();
    });
  }

  const revealTargets = document.querySelectorAll('[data-reveal]');
  function revealVisibleSections() {
    const thresholdY = window.innerHeight + 40;
    revealTargets.forEach((el) => {
      if (el.classList.contains('is-visible')) return;
      if (el.getBoundingClientRect().top <= thresholdY) {
        el.classList.add('is-visible');
      }
    });
  }

  if (reducedMotion || !('IntersectionObserver' in window)) {
    revealTargets.forEach((el) => el.classList.add('is-visible'));
  } else {
    const revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            revealObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: '0px 0px -16px 0px' }
    );
    revealTargets.forEach((el) => revealObserver.observe(el));
    window.addEventListener('scroll', revealVisibleSections, { passive: true });
    revealVisibleSections();
  }

  let modalOpen = false;

  if (!reducedMotion) {
    const skiperV1Groups = Array.from(document.querySelectorAll('[data-skiper-v1]')).map((heading) => {
      const rawText = (heading.textContent || '').trim();
      heading.setAttribute('aria-label', rawText);
      heading.classList.add('skiper-v1-host');
      const words = rawText.split(/\s+/);
      const chars = [];
      heading.textContent = '';

      words.forEach((word, wIdx) => {
        const wordSpan = document.createElement('span');
        wordSpan.className = 'skiper-word';
        wordSpan.setAttribute('aria-hidden', 'true');
        Array.from(word).forEach((ch) => {
          const chSpan = document.createElement('span');
          chSpan.className = 'skiper-char';
          chSpan.textContent = ch;
          wordSpan.appendChild(chSpan);
          chars.push(chSpan);
        });
        heading.appendChild(wordSpan);
        if (wIdx < words.length - 1) {
          const sp = document.createElement('span');
          sp.className = 'skiper-space';
          sp.setAttribute('aria-hidden', 'true');
          sp.textContent = ' ';
          heading.appendChild(sp);
          chars.push(null);
        }
      });

      const centerIndex = Math.floor(chars.length * 0.5);
      return {
        heading,
        chars: chars
          .map((el, idx) => (el ? { el, dist: idx - centerIndex } : null))
          .filter(Boolean)
      };
    });

    const panelCards = [];
    document.querySelectorAll('.two-panel-row').forEach((row) => {
      const panels = row.querySelectorAll('.pastel-panel');
      if (panels[0]) panelCards.push({ el: panels[0], dir: -1 });
      if (panels[1]) panelCards.push({ el: panels[1], dir: 1 });
    });

    const stackGroups = Array.from(document.querySelectorAll('.stacked-cards')).map((host) => ({
      host,
      left: host.querySelector('.stack-card--left'),
      right: host.querySelector('.stack-card--right'),
      center: host.querySelector('.stack-card--center')
    }));

    const mosaicGroups = Array.from(document.querySelectorAll('.journal-mosaic')).map((host) => ({
      host,
      leftCards: Array.from(host.querySelectorAll('.mosaic-col:first-child .mosaic-card')),
      rightCards: Array.from(host.querySelectorAll('.mosaic-col--offset .mosaic-card'))
    }));

    const tileGroups = Array.from(document.querySelectorAll('.tiles-grid-preview')).map((host) => ({
      host,
      oddTiles: Array.from(host.querySelectorAll('.mini-tile:nth-child(odd)')),
      evenTiles: Array.from(host.querySelectorAll('.mini-tile:nth-child(even)'))
    }));

    const editorialPairs = [];
    document.querySelectorAll('.cream-story-box').forEach((box) => {
      editorialPairs.push({
        host: box,
        leftEl: box.querySelector('.cream-visual-wrap'),
        rightEl: box.querySelector('.cream-copy-wrap')
      });
    });
    document.querySelectorAll('.mint-feature-row').forEach((row) => {
      const isRev = row.classList.contains('mint-feature-row--reverse');
      const copy = row.querySelector('.mint-copy-col');
      const media = row.querySelector('.mint-media-col');
      editorialPairs.push({
        host: row,
        leftEl: isRev ? media : copy,
        rightEl: isRev ? copy : media
      });
    });

    const heroChevronEl = document.querySelector('.hero-chevron-wrap');
    const transitionBands = Array.from(document.querySelectorAll('.transition-band')).map((band) => ({
      band,
      svg: band.querySelector('.organic-bg-svg')
    })).filter((item) => item.svg);

    const parallaxNodes = !isTouchDevice
      ? Array.from(document.querySelectorAll('[data-parallax]')).map((el) => ({
          el,
          speed: parseFloat(el.getAttribute('data-parallax-speed') || '0.05'),
          rot: parseFloat(el.getAttribute('data-parallax-rot') || '0')
        }))
      : [];

    const photoParallaxNodes = !isTouchDevice
      ? Array.from(document.querySelectorAll('[data-photo-parallax]')).map((el) => ({
          el,
          host: el.closest('svg') || el,
          range: parseFloat(el.getAttribute('data-photo-parallax') || '16')
        }))
      : [];

    let scrollRafScheduled = false;

    function progressForTop(top, startY, endY) {
      const raw = (startY - top) / (startY - endY);
      const clamped = Math.max(0, Math.min(1, raw));
      return 1 - Math.pow(1 - clamped, 2.35);
    }

    function applyCardStyle(el, x, y, rot, scale, op) {
      if (!el) return;
      el.style.setProperty('--card-x', `${x.toFixed(1)}px`);
      el.style.setProperty('--card-y', `${y.toFixed(1)}px`);
      el.style.setProperty('--card-rot', `${rot.toFixed(2)}deg`);
      el.style.setProperty('--card-scale', scale.toFixed(3));
      el.style.setProperty('--card-op', op.toFixed(3));
    }

    function applyEditorialStyle(el, x, y, scale, op) {
      if (!el) return;
      el.style.setProperty('--ed-x', `${x.toFixed(1)}px`);
      el.style.setProperty('--ed-y', `${y.toFixed(1)}px`);
      el.style.setProperty('--ed-scale', scale.toFixed(3));
      el.style.setProperty('--ed-op', op.toFixed(3));
    }

    function updateScrollEffects() {
      scrollRafScheduled = false;
      if (document.hidden || modalOpen) return;

      const vh = window.innerHeight || 900;
      const vw = window.innerWidth || 1440;
      const halfVh = vh * 0.5;
      const compact = vw <= 640;

      const skiperV1Measures = skiperV1Groups.map((group) => ({
        group,
        top: group.heading.getBoundingClientRect().top
      }));

      const panelMeasures = panelCards.map((item) => ({
        item,
        top: item.el.getBoundingClientRect().top
      }));

      const stackMeasures = stackGroups.map((group) => ({
        group,
        top: group.host.getBoundingClientRect().top
      }));

      const mosaicMeasures = mosaicGroups.map((group) => ({
        group,
        top: group.host.getBoundingClientRect().top
      }));

      const tileMeasures = tileGroups.map((group) => ({
        group,
        top: group.host.getBoundingClientRect().top
      }));

      const editorialMeasures = editorialPairs.map((pair) => ({
        pair,
        top: pair.host.getBoundingClientRect().top
      }));

      const bandMeasures = transitionBands.map((item) => {
        const rect = item.band.getBoundingClientRect();
        const center = rect.top + rect.height * 0.5;
        return {
          item,
          norm: Math.max(-1, Math.min(1, (center - halfVh) / (vh * 0.7)))
        };
      });

      const heroRect = heroChevronEl ? heroChevronEl.getBoundingClientRect() : null;

      const elemMeasures = parallaxNodes.map((item) => {
        const rect = item.el.getBoundingClientRect();
        return {
          item,
          visible: rect.bottom >= -160 && rect.top <= vh + 160,
          offset: rect.top + rect.height * 0.5 - halfVh
        };
      });

      const photoMeasures = photoParallaxNodes.map((item) => {
        const rect = item.host.getBoundingClientRect();
        const center = rect.top + rect.height * 0.5 - halfVh;
        const progress = Math.max(-1, Math.min(1, center / halfVh));
        return {
          item,
          visible: rect.bottom >= -160 && rect.top <= vh + 160,
          py: -progress * item.range
        };
      });

      const v1StepX = compact ? 7 : 18;
      const v1StepRot = compact ? 18 : 34;
      skiperV1Measures.forEach(({ group, top }) => {
        const ease = progressForTop(top, vh * 1.02, vh * 0.40);
        const rem = 1 - ease;
        const op = 0.15 + 0.85 * ease;
        group.chars.forEach(({ el, dist }) => {
          if (rem <= 0.001) {
            el.style.transform = 'translate3d(0px, 0px, 0px) rotateX(0deg)';
            el.style.opacity = '1';
          } else {
            const clampedDist = Math.max(-14, Math.min(14, dist));
            const x = clampedDist * v1StepX * rem;
            const y = Math.abs(clampedDist) * -1.4 * rem;
            const rotX = clampedDist * v1StepRot * rem;
            el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0px) rotateX(${rotX.toFixed(1)}deg)`;
            el.style.opacity = op.toFixed(3);
          }
        });
      });

      const panelAmpX = compact ? 70 : 210;
      const panelAmpY = compact ? 36 : 64;
      panelMeasures.forEach(({ item, top }) => {
        const ease = progressForTop(top, vh * 1.04, vh * 0.36);
        const rem = 1 - ease;
        applyCardStyle(
          item.el,
          item.dir * panelAmpX * rem,
          panelAmpY * rem,
          item.dir * 5.2 * rem,
          0.86 + 0.14 * ease,
          0.12 + 0.88 * ease
        );
      });

      const stackAmpX = compact ? 64 : 135;
      stackMeasures.forEach(({ group, top }) => {
        const ease = progressForTop(top, vh * 1.02, vh * 0.36);
        const rem = 1 - ease;
        const scale = 0.72 + 0.28 * ease;
        applyCardStyle(group.left, -stackAmpX * rem, -34 * rem, -30 * rem, scale, 0.92 * (0.15 + 0.85 * ease));
        applyCardStyle(group.right, stackAmpX * rem, -34 * rem, 30 * rem, scale, 0.92 * (0.15 + 0.85 * ease));
        applyCardStyle(group.center, 0, 42 * rem, 0, 0.78 + 0.22 * ease, 0.2 + 0.8 * ease);
      });

      const mosaicAmpX = compact ? 48 : 105;
      mosaicMeasures.forEach(({ group, top }) => {
        const ease = progressForTop(top, vh * 1.02, vh * 0.38);
        const rem = 1 - ease;
        const scale = 0.76 + 0.24 * ease;
        group.leftCards.forEach((card) => {
          applyCardStyle(card, -mosaicAmpX * rem, -28 * rem, -18 * rem, scale, 0.18 + 0.82 * ease);
        });
        group.rightCards.forEach((card) => {
          applyCardStyle(card, mosaicAmpX * rem, -28 * rem, 18 * rem, scale, 0.18 + 0.82 * ease);
        });
      });

      const tileAmpX = compact ? 36 : 72;
      tileMeasures.forEach(({ group, top }) => {
        const ease = progressForTop(top, vh * 1.02, vh * 0.38);
        const rem = 1 - ease;
        const scale = 0.78 + 0.22 * ease;
        group.oddTiles.forEach((tile) => {
          applyCardStyle(tile, -tileAmpX * rem, 34 * rem, 0, scale, 0.2 + 0.8 * ease);
        });
        group.evenTiles.forEach((tile) => {
          applyCardStyle(tile, tileAmpX * rem, 34 * rem, 0, scale, 0.2 + 0.8 * ease);
        });
      });

      const edAmpX = compact ? 34 : 78;
      editorialMeasures.forEach(({ pair, top }) => {
        const ease = progressForTop(top, vh * 1.02, vh * 0.42);
        const rem = 1 - ease;
        const scale = 0.90 + 0.10 * ease;
        const op = 0.2 + 0.8 * ease;
        applyEditorialStyle(pair.leftEl, -edAmpX * rem, 22 * rem, scale, op);
        applyEditorialStyle(pair.rightEl, edAmpX * rem, 22 * rem, scale, op);
      });

      bandMeasures.forEach(({ item, norm }) => {
        const sc = 1.06 - Math.abs(norm) * 0.28;
        item.svg.style.setProperty('--band-scale', sc.toFixed(3));
      });

      if (heroChevronEl && heroRect && document.body.classList.contains('site-ready')) {
        const heroOut = Math.max(0, Math.min(1, -heroRect.top / (vh * 0.75)));
        const hScale = 1 - heroOut * 0.08;
        heroChevronEl.style.setProperty('--hero-scale', hScale.toFixed(3));
      }

      elemMeasures.forEach(({ item, visible, offset }) => {
        if (!visible) return;
        const shift = Math.max(-44, Math.min(44, -offset * item.speed));
        item.el.style.setProperty('--spy', `${shift.toFixed(1)}px`);
        if (item.rot !== 0) {
          const r = Math.max(-item.rot, Math.min(item.rot, (offset / halfVh) * item.rot));
          item.el.style.setProperty('--srot', `${r.toFixed(2)}deg`);
        }
      });

      photoMeasures.forEach(({ item, visible, py }) => {
        if (!visible) return;
        item.el.style.setProperty('--img-py', `${py.toFixed(1)}px`);
      });
    }

    function scheduleScrollEffects() {
      if (scrollRafScheduled) return;
      scrollRafScheduled = true;
      window.requestAnimationFrame(updateScrollEffects);
    }

    window.addEventListener('scroll', scheduleScrollEffects, { passive: true });
    window.addEventListener('resize', scheduleScrollEffects, { passive: true });
    updateScrollEffects();
  }

  const trailLayer = document.getElementById('cursorTrailLayer');
  const TRAIL_PHOTOS = [
    './assets/photos/trail/trail-01.webp',
    './assets/photos/trail/trail-02.webp',
    './assets/photos/trail/trail-03.webp',
    './assets/photos/trail/trail-04.webp',
    './assets/photos/trail/trail-05.webp',
    './assets/photos/trail/trail-06.webp',
    './assets/photos/trail/trail-07.webp',
    './assets/photos/trail/trail-08.webp',
    './assets/photos/trail/trail-09.webp',
    './assets/photos/trail/trail-10.webp'
  ];
  const TRAIL_SHAPES = [
    'shape-circle',
    'shape-rounded-square',
    'shape-rounded-rect',
    'shape-triangle',
    'shape-star4',
    'shape-star5',
    'shape-diamond',
    'shape-scallop',
    'shape-flower',
    'shape-blob',
    'shape-hexagon',
    'shape-butterfly',
    'shape-asymmetric',
    'shape-arrow'
  ];

  function createShuffledDeck(items) {
    let deck = [];
    let lastPicked = null;

    function refill() {
      deck = items.slice();
      for (let i = deck.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = deck[i];
        deck[i] = deck[j];
        deck[j] = tmp;
      }
      if (deck.length > 1 && deck[deck.length - 1] === lastPicked) {
        const swapIdx = Math.floor(Math.random() * (deck.length - 1));
        const tmp = deck[deck.length - 1];
        deck[deck.length - 1] = deck[swapIdx];
        deck[swapIdx] = tmp;
      }
    }

    return function next() {
      if (deck.length === 0) refill();
      const val = deck.pop();
      lastPicked = val;
      return val;
    };
  }

  if (trailLayer && !reducedMotion && !isTouchDevice) {
    const POOL_SIZE = 20;
    const MAX_VISIBLE = 7;
    const pool = [];
    const nextPhoto = createShuffledDeck(TRAIL_PHOTOS);
    const nextShape = createShuffledDeck(TRAIL_SHAPES);
    let poolIndex = 0;
    let zCounter = 1;
    let lastX = null;
    let lastY = null;
    let prevDirX = 0;
    let prevDirY = 0;
    let idleTimer = null;

    for (let i = 0; i < POOL_SIZE; i += 1) {
      const box = document.createElement('div');
      const initialShape = TRAIL_SHAPES[i % TRAIL_SHAPES.length];
      box.className = `cursor-trail-item ${initialShape}`;
      const img = document.createElement('img');
      img.className = 'cursor-trail-photo';
      img.alt = '';
      img.decoding = 'async';
      img.src = TRAIL_PHOTOS[i % TRAIL_PHOTOS.length];
      box.appendChild(img);
      trailLayer.appendChild(box);
      pool.push({ el: box, img, shape: initialShape, active: false, timer: null });
    }

    function clearTrail() {
      pool.forEach((item) => {
        if (item.timer) {
          window.clearTimeout(item.timer);
          item.timer = null;
        }
        if (item.active) {
          item.active = false;
          item.el.classList.remove('is-active', 'is-primed');
          item.el.classList.add('is-exiting');
        }
      });
      lastX = null;
      lastY = null;
      prevDirX = 0;
      prevDirY = 0;
    }

    function retireSlot(slot) {
      if (!slot.active) return;
      slot.active = false;
      if (slot.timer) {
        window.clearTimeout(slot.timer);
        slot.timer = null;
      }
      slot.el.classList.remove('is-active', 'is-primed');
      slot.el.classList.add('is-exiting');
    }

    function isInteractiveTarget(target) {
      if (!target || typeof target.closest !== 'function') return false;
      return Boolean(target.closest('a, button, input, select, textarea, label, [role="button"], .modal-sheet, .site-nav-bar'));
    }

    function spawnCard(x, y, dx, dy) {
      const oldestIdx = (poolIndex - MAX_VISIBLE + POOL_SIZE) % POOL_SIZE;
      retireSlot(pool[oldestIdx]);

      const slot = pool[poolIndex];
      poolIndex = (poolIndex + 1) % POOL_SIZE;
      if (slot.timer) window.clearTimeout(slot.timer);

      const chosenShape = nextShape();
      const chosenPhoto = nextPhoto();
      if (slot.shape !== chosenShape) {
        slot.el.classList.remove(slot.shape);
        slot.el.classList.add(chosenShape);
        slot.shape = chosenShape;
      }
      if (slot.img.getAttribute('src') !== chosenPhoto) {
        slot.img.setAttribute('src', chosenPhoto);
      }

      const len = Math.hypot(dx, dy) || 1;
      const nx = dx / len;
      const ny = dy / len;
      const rotDeg = Math.max(-8, Math.min(8, nx * 7 - ny * 2.5));

      zCounter = zCounter >= 30 ? 1 : zCounter + 1;
      slot.active = true;
      slot.el.style.zIndex = String(zCounter);
      slot.el.style.setProperty('--tx', `${Math.round(x)}px`);
      slot.el.style.setProperty('--ty', `${Math.round(y)}px`);
      slot.el.style.setProperty('--rot-start', `${(rotDeg * 0.4).toFixed(2)}deg`);
      slot.el.style.setProperty('--rot', `${rotDeg.toFixed(2)}deg`);
      slot.el.style.setProperty('--rot-end', `${(rotDeg * 1.2).toFixed(2)}deg`);
      slot.el.style.setProperty('--exit-x', `${Math.round(nx * 10)}px`);
      slot.el.style.setProperty('--exit-y', `${Math.round(ny * 10)}px`);

      slot.el.classList.remove('is-exiting', 'is-active');
      slot.el.classList.add('is-primed');
      void slot.el.offsetWidth;
      slot.el.classList.remove('is-primed');
      slot.el.classList.add('is-active');

      slot.timer = window.setTimeout(() => {
        retireSlot(slot);
      }, 900);
    }

    function handleMouseMove(e) {
      if (!preloaderFinished || modalOpen || document.hidden || isInteractiveTarget(e.target)) {
        return;
      }

      const x = e.clientX;
      const y = e.clientY;

      if (lastX === null || lastY === null) {
        lastX = x;
        lastY = y;
        return;
      }

      const dx = x - lastX;
      const dy = y - lastY;
      const dist = Math.hypot(dx, dy);
      const baseThreshold = Math.max(44, Math.min(60, window.innerWidth / 24));
      const hasPrevDir = prevDirX !== 0 || prevDirY !== 0;
      const dot = hasPrevDir && dist > 0 ? (dx * prevDirX + dy * prevDirY) / dist : 1;
      const threshold = dot < 0.25 ? baseThreshold * 0.6 : baseThreshold;

      if (dist < threshold) return;

      if (dist > baseThreshold * 2.2) {
        spawnCard(lastX + dx * 0.5, lastY + dy * 0.5, dx, dy);
      }
      spawnCard(x, y, dx, dy);

      prevDirX = dx / dist;
      prevDirY = dy / dist;
      lastX = x;
      lastY = y;

      if (idleTimer) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(clearTrail, 1050);
    }

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    document.addEventListener('mouseleave', clearTrail);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearTrail();
    });
    window.__clearXmapsTrail = clearTrail;
  }

  const mobileMenuBtn = document.getElementById('mobileMenuBtn');
  const mobileNavDrawer = document.getElementById('mobileNavDrawer');

  function setMobileMenu(open) {
    if (!mobileMenuBtn || !mobileNavDrawer) return;
    mobileNavDrawer.classList.toggle('is-open', open);
    mobileNavDrawer.setAttribute('aria-hidden', String(!open));
    mobileMenuBtn.setAttribute('aria-expanded', String(open));
  }

  if (mobileMenuBtn && mobileNavDrawer) {
    mobileMenuBtn.addEventListener('click', () => {
      const currentlyOpen = mobileNavDrawer.classList.contains('is-open');
      setMobileMenu(!currentlyOpen);
    });
    mobileNavDrawer.querySelectorAll('a[href]').forEach((link) => {
      link.addEventListener('click', () => setMobileMenu(false));
    });
    window.addEventListener(
      'resize',
      () => {
        if (window.innerWidth > 960 && mobileNavDrawer.classList.contains('is-open')) {
          setMobileMenu(false);
        }
      },
      { passive: true }
    );
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const BASE_FREQ_X = 0.035;
  const BASE_FREQ_Y = 0.08;
  const liquidButtonsState = [];

  function clampVal(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function cloneInvertedContent(source, dest) {
    const fragment = document.createDocumentFragment();
    source.childNodes.forEach((node) => {
      const clone = node.cloneNode(true);
      if (clone instanceof Element) {
        clone.removeAttribute('id');
        clone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
      }
      fragment.append(clone);
    });
    fragment.normalize();
    fragment.querySelectorAll('svg title, svg desc').forEach((el) => el.remove());

    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);
    for (let i = 0; i < textNodes.length; i += 1) {
      const text = textNodes[i];
      if (!text.data.trim() || text.parentNode instanceof SVGElement) continue;
      const label = document.createElement('span');
      label.setAttribute('data-liquid-text', text.data);
      text.replaceWith(label);
    }
    dest.replaceChildren(fragment);
  }

  function createSvgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs).forEach((k) => el.setAttribute(k, String(attrs[k])));
    return el;
  }

  function initLiquidButton(btn, idx) {
    btn.classList.add('liquid-btn');
    const instanceId = `liquid-ink-btn-${idx}`;
    const filterId = `${instanceId}-filter`;
    const clipPathId = `${instanceId}-clip`;

    const contentSpan = document.createElement('span');
    contentSpan.className = 'liquid-content';
    contentSpan.setAttribute('data-liquid-content', '');
    while (btn.firstChild) {
      contentSpan.appendChild(btn.firstChild);
    }

    const svg = createSvgEl('svg', {
      class: 'liquid-svg',
      'aria-hidden': 'true',
      focusable: 'false'
    });
    const defs = createSvgEl('defs', {});
    const filter = createSvgEl('filter', {
      id: filterId,
      x: '-35%',
      y: '-45%',
      width: '170%',
      height: '190%',
      colorInterpolationFilters: 'sRGB'
    });
    const turbulence = createSvgEl('feTurbulence', {
      type: 'fractalNoise',
      baseFrequency: `${BASE_FREQ_X} ${BASE_FREQ_Y}`,
      numOctaves: '2',
      seed: '8',
      result: 'liquid-noise'
    });
    const displacement = createSvgEl('feDisplacementMap', {
      in: 'SourceGraphic',
      in2: 'liquid-noise',
      scale: '5',
      xChannelSelector: 'R',
      yChannelSelector: 'G'
    });
    filter.appendChild(turbulence);
    filter.appendChild(displacement);

    const clipPath = createSvgEl('clipPath', {
      id: clipPathId,
      clipPathUnits: 'userSpaceOnUse'
    });
    const clipEllipse = createSvgEl('ellipse', { cx: '0', cy: '0', rx: '0', ry: '0' });
    clipPath.appendChild(clipEllipse);
    defs.appendChild(filter);
    defs.appendChild(clipPath);

    const blob = createSvgEl('ellipse', {
      class: 'liquid-blob',
      filter: `url(#${filterId})`,
      cx: '0',
      cy: '0',
      rx: '0',
      ry: '0'
    });
    const ripple = createSvgEl('circle', {
      class: 'liquid-ripple',
      filter: `url(#${filterId})`,
      cx: '0',
      cy: '0',
      r: '0'
    });
    ripple.style.strokeWidth = '2.4px';

    svg.appendChild(defs);
    svg.appendChild(blob);
    svg.appendChild(ripple);

    const invertedSpan = document.createElement('span');
    invertedSpan.className = 'liquid-inverted';
    invertedSpan.setAttribute('data-liquid-inverted', '');
    invertedSpan.setAttribute('aria-hidden', 'true');
    invertedSpan.style.clipPath = `url(#${clipPathId})`;
    invertedSpan.style.webkitClipPath = `url(#${clipPathId})`;

    btn.appendChild(svg);
    btn.appendChild(contentSpan);
    btn.appendChild(invertedSpan);

    cloneInvertedContent(contentSpan, invertedSpan);
    const observer = new MutationObserver(() => {
      cloneInvertedContent(contentSpan, invertedSpan);
    });
    observer.observe(contentSpan, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true
    });

    const state = {
      btn,
      x: 0,
      y: 0,
      radius: 0,
      radiusVelocity: 0,
      pointerActive: false,
      focusActive: false,
      targetSpeed: 0,
      speed: 0,
      targetAngle: 0,
      angle: 0,
      stretch: 1,
      frame: 0,
      lastFrame: 0,
      lastPointerTime: 0,
      lastPointerX: 0,
      lastPointerY: 0,
      time: 0,
      unstableJitterX: 0,
      unstableJitterY: 0,
      randomSeed: 8,
      ringProgress: 0,
      ringPhase: 0,
      ringX: 0,
      ringY: 0,
      ringEscapeAngle: 0,
      ringPeakScale: 0.58,
      ringDipRatio: 0.86,
      ringSpeedMult: 1.0
    };
    liquidButtonsState.push(state);

    function getDimensions() {
      const rect = svg.getBoundingClientRect();
      return { width: btn.clientWidth, height: btn.clientHeight, rect };
    }

    function toLocalPoint(clientX, clientY) {
      const dims = getDimensions();
      if (!dims.rect || dims.width <= 0 || dims.height <= 0 || dims.rect.width <= 0 || dims.rect.height <= 0) {
        return null;
      }
      return {
        x: clampVal(((clientX - dims.rect.left) * dims.width) / dims.rect.width, 0, dims.width),
        y: clampVal(((clientY - dims.rect.top) * dims.height) / dims.rect.height, 0, dims.height),
        width: dims.width,
        height: dims.height
      };
    }

    function setEllipseAttrs(el, rx, ry, angle) {
      const rxPos = Math.max(0, rx);
      const ryPos = Math.max(0, ry);
      const renderX = state.x + state.unstableJitterX;
      const renderY = state.y + state.unstableJitterY;
      el.setAttribute('cx', String(renderX));
      el.setAttribute('cy', String(renderY));
      el.setAttribute('rx', String(rxPos));
      el.setAttribute('ry', String(ryPos));
      el.setAttribute('transform', `rotate(${angle} ${renderX} ${renderY})`);
    }

    function renderShape() {
      const dims = getDimensions();
      if (dims.width <= 0 || dims.height <= 0) return;
      const axisScale = Math.sqrt(state.stretch);
      const rx = state.radius * axisScale;
      const ry = state.radius / axisScale;

      setEllipseAttrs(blob, rx, ry, state.angle);
      setEllipseAttrs(clipEllipse, rx, ry, state.angle);

      if (!reducedMotion) {
        const breathing = 1 + Math.sin(state.time * 2.5) * 0.12;
        turbulence.setAttribute(
          'baseFrequency',
          `${(BASE_FREQ_X * breathing).toFixed(4)} ${(BASE_FREQ_Y * (2 - breathing)).toFixed(4)}`
        );
      }

      const shimmer = Math.sin(state.time * 4) * 1.5;
      const ringTurb = state.ringPhase > 0 ? (1 - state.ringProgress) * 18 : 0;
      const dispScale = reducedMotion ? 0 : 4.5 + state.speed * 18 + shimmer + ringTurb;
      displacement.setAttribute('scale', dispScale.toFixed(2));

      if (state.ringPhase > 0) {
        const baseDim = Math.min(dims.width, dims.height);
        const peakRadius = baseDim * state.ringPeakScale;
        const recoilDipRadius = peakRadius * state.ringDipRatio;
        let currentRadius = 0;
        let currentOpacity = 0;
        let currentStroke = 2.4;

        if (state.ringPhase === 1) {
          const easeOut = 1 - Math.pow(1 - state.ringProgress, 3);
          currentRadius = easeOut * peakRadius;
          currentOpacity = 0.95 - state.ringProgress * 0.12;
          currentStroke = 2.6 - state.ringProgress * 0.3;
        } else if (state.ringPhase === 2) {
          const recoil = Math.sin(state.ringProgress * Math.PI);
          currentRadius = peakRadius - recoil * (peakRadius - recoilDipRadius);
          currentOpacity = 0.88;
          currentStroke = 2.3;
        } else if (state.ringPhase === 3) {
          const p = state.ringProgress;
          currentRadius = recoilDipRadius + p * Math.max(dims.width, dims.height) * 0.85;
          currentOpacity = Math.max(0, 0.88 * (1 - p));
          currentStroke = Math.max(1, 2.3 * (1 - p * 0.6));
        }

        ripple.setAttribute('cx', String(state.ringX + state.unstableJitterX * 0.5));
        ripple.setAttribute('cy', String(state.ringY + state.unstableJitterY * 0.5));
        ripple.setAttribute('r', String(Math.max(0, currentRadius)));
        ripple.setAttribute('opacity', String(Math.max(0, currentOpacity)));
        ripple.style.strokeWidth = `${currentStroke.toFixed(2)}px`;
        ripple.style.display = 'block';
      } else {
        ripple.style.display = 'none';
      }
    }

    function maxCornerDistance(width, height, x, y) {
      return Math.max(
        Math.hypot(x, y),
        Math.hypot(width - x, y),
        Math.hypot(x, height - y),
        Math.hypot(width - x, height - y)
      );
    }

    function tick(now) {
      state.frame = 0;
      const dt =
        state.lastFrame === 0
          ? 1 / 60
          : clampVal((now - state.lastFrame) / 1000, 1 / 240, 1 / 30);
      state.lastFrame = now;
      state.time += dt;

      const dims = getDimensions();
      if (dims.width <= 0 || dims.height <= 0) return;

      if (reducedMotion) {
        state.unstableJitterX = 0;
        state.unstableJitterY = 0;
        state.ringPhase = 0;
        state.ringProgress = 0;
      } else {
        const t = state.time;
        state.unstableJitterX =
          Math.sin(t * 3.7) * 2.2 + Math.sin(t * 7.1 + 1.2) * 1.4 + Math.cos(t * 11.3) * 0.8;
        state.unstableJitterY =
          Math.cos(t * 3.1) * 1.8 + Math.sin(t * 6.3 + 2.4) * 1.2 + Math.sin(t * 13.1) * 0.6;
      }

      const speedLerp = 1 - Math.exp(-dt / 0.105);
      state.speed += (state.targetSpeed - state.speed) * speedLerp;
      state.targetSpeed = 0;

      const breathingStretch = reducedMotion ? 0 : Math.sin(state.time * 2.8) * 0.04;
      const desiredStretch = 1 + state.speed * 0.55 + (state.pointerActive ? breathingStretch : 0);
      state.stretch += (desiredStretch - state.stretch) * (1 - Math.exp(-dt / 0.08));

      const angleDelta = ((state.targetAngle - state.angle + 540) % 360) - 180;
      state.angle += angleDelta * (1 - Math.exp(-dt / 0.075));

      if (!reducedMotion) {
        if (state.ringPhase === 1) {
          state.ringProgress += dt * 3.8 * state.ringSpeedMult;
          if (state.ringProgress >= 1) {
            state.ringPhase = 2;
            state.ringProgress = 0;
          }
        } else if (state.ringPhase === 2) {
          state.ringProgress += dt * 7.8 * state.ringSpeedMult;
          if (state.ringProgress >= 1) {
            state.ringPhase = 3;
            state.ringProgress = 0;
          }
        } else if (state.ringPhase === 3) {
          state.ringProgress += dt * 3.5 * state.ringSpeedMult;
          const glideSpeed = Math.max(dims.width, dims.height) * 1.55 * dt * state.ringSpeedMult;
          state.ringX += Math.cos(state.ringEscapeAngle) * glideSpeed;
          state.ringY += Math.sin(state.ringEscapeAngle) * glideSpeed;
          if (state.ringProgress >= 1) {
            state.ringPhase = 0;
            state.ringProgress = 0;
          }
        }
      }

      const active = (state.pointerActive || state.focusActive) && !btn.disabled;
      const targetRadius = active
        ? maxCornerDistance(dims.width, dims.height, state.x, state.y) * Math.sqrt(state.stretch) * 1.14
        : 0;

      if (reducedMotion) {
        state.radius = targetRadius;
        state.radiusVelocity = 0;
      } else {
        const spring = 150;
        const damping = 24;
        const acceleration = (targetRadius - state.radius) * spring - state.radiusVelocity * damping;
        state.radiusVelocity += acceleration * dt;
        state.radius += state.radiusVelocity * dt;
      }

      if (state.radius < 0) {
        state.radius = 0;
        state.radiusVelocity = 0;
      }

      renderShape();

      if (active || state.ringPhase > 0 || Math.abs(state.radius) > 0.1) {
        state.frame = window.requestAnimationFrame(tick);
      } else {
        state.lastFrame = 0;
        state.radius = 0;
        state.radiusVelocity = 0;
        state.stretch = 1;
        state.speed = 0;
        state.ringPhase = 0;
        renderShape();
      }
    }

    function scheduleFrame() {
      if (state.frame === 0) {
        state.frame = window.requestAnimationFrame(tick);
      }
    }

    state.scheduleFrame = scheduleFrame;

    function setOrigin(clientX, clientY) {
      const point = toLocalPoint(clientX, clientY);
      if (!point) return;
      state.x = point.x;
      state.y = point.y;
      renderShape();
    }

    function updateVelocity(e) {
      const now = performance.now();
      if (state.lastPointerTime > 0) {
        const elapsed = Math.max(8, now - state.lastPointerTime);
        const dx = e.clientX - state.lastPointerX;
        const dy = e.clientY - state.lastPointerY;
        const pxPerMs = Math.hypot(dx, dy) / elapsed;
        state.targetSpeed = clampVal(pxPerMs / 1.65, 0, 1);
        if (Math.hypot(dx, dy) > 0.5) {
          state.targetAngle = Math.atan2(dy, dx) * (180 / Math.PI);
        }
      }
      state.lastPointerTime = now;
      state.lastPointerX = e.clientX;
      state.lastPointerY = e.clientY;
    }

    function triggerClickImpulse(clientX, clientY) {
      const point = toLocalPoint(clientX, clientY);
      if (!point) return;
      state.ringX = point.x;
      state.ringY = point.y;
      state.ringPhase = 1;
      state.ringProgress = 0;
      state.randomSeed = Math.floor(Math.random() * 9999) + 1;
      turbulence.setAttribute('seed', String(state.randomSeed));
      state.ringPeakScale = 0.56 + Math.random() * 0.09;
      state.ringDipRatio = 0.82 + Math.random() * 0.08;
      state.ringSpeedMult = 0.92 + Math.random() * 0.22;

      const dx = point.x - point.width * 0.5;
      const dy = point.y - point.height * 0.5;
      const baseAngle = Math.hypot(dx, dy) > 2 ? Math.atan2(dy, dx) : -Math.PI * 0.5;
      state.ringEscapeAngle = baseAngle + (Math.random() - 0.5) * 0.85;
      state.radiusVelocity += 130 + Math.random() * 50;
      scheduleFrame();
    }

    btn.addEventListener('pointerenter', (e) => {
      if (btn.disabled || e.pointerType === 'touch') return;
      state.pointerActive = true;
      setOrigin(e.clientX, e.clientY);
      updateVelocity(e);
      scheduleFrame();
    });

    btn.addEventListener('pointermove', (e) => {
      if (btn.disabled || e.pointerType === 'touch') return;
      setOrigin(e.clientX, e.clientY);
      updateVelocity(e);
      scheduleFrame();
    });

    btn.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'touch') {
        setOrigin(e.clientX, e.clientY);
      }
      state.pointerActive = false;
      state.lastPointerTime = 0;
      btn.classList.remove('is-pressed');
      scheduleFrame();
    });

    btn.addEventListener('pointerdown', (e) => {
      if (btn.disabled) return;
      state.pointerActive = true;
      btn.classList.add('is-pressed');
      setOrigin(e.clientX, e.clientY);
      triggerClickImpulse(e.clientX, e.clientY);
    });

    btn.addEventListener('pointerup', (e) => {
      btn.classList.remove('is-pressed');
      if (e.pointerType === 'touch') {
        state.pointerActive = false;
        scheduleFrame();
      }
    });

    btn.addEventListener('pointercancel', () => {
      state.pointerActive = false;
      state.lastPointerTime = 0;
      btn.classList.remove('is-pressed');
      scheduleFrame();
    });

    btn.addEventListener('focus', () => {
      const focusVisible = btn.matches(':focus-visible') && !btn.disabled;
      state.focusActive = Boolean(focusVisible);
      if (focusVisible) {
        const dims = getDimensions();
        state.x = dims.width * 0.5;
        state.y = dims.height * 0.5;
        renderShape();
        scheduleFrame();
      }
    });

    btn.addEventListener('blur', () => {
      state.focusActive = false;
      scheduleFrame();
    });

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        const dims = getDimensions();
        if (state.x === 0 && state.y === 0 && dims.width > 0) {
          state.x = dims.width * 0.5;
          state.y = dims.height * 0.5;
        }
        renderShape();
      });
      ro.observe(btn);
    }
  }

  document.querySelectorAll('[data-liquid-btn]').forEach((btn, idx) => {
    initLiquidButton(btn, idx);
  });

  window.addEventListener('blur', () => {
    liquidButtonsState.forEach((state) => {
      state.pointerActive = false;
      state.focusActive = false;
      state.lastPointerTime = 0;
      state.btn.classList.remove('is-pressed');
      if (state.scheduleFrame) state.scheduleFrame();
    });
  });

  const modal = document.getElementById('preregModal');
  const closeBtn = document.getElementById('preregCloseBtn');
  const doneBtn = document.getElementById('preregDoneBtn');
  const formView = document.getElementById('preregFormView');
  const successView = document.getElementById('preregSuccessView');
  const form = document.getElementById('preregForm');
  const emailInput = document.getElementById('preregEmailInput');
  const trapInput = document.getElementById('preregWebsiteTrap');
  const feedbackEl = document.getElementById('preregFeedback');
  const submitBtn = document.getElementById('preregSubmitBtn');

  function setSubmitLabel(text) {
    if (!submitBtn) return;
    const contentEl = submitBtn.querySelector('.liquid-content');
    if (contentEl) {
      contentEl.textContent = text;
    } else {
      submitBtn.textContent = text;
    }
  }
  const deliveryNoteEl = document.getElementById('preregDeliveryNote');
  const platformButtons = Array.from(document.querySelectorAll('[data-platform-choice]'));

  let selectedPlatform = 'both';
  let triggerElement = null;
  let savedScrollY = 0;
  let isSubmitting = false;

  const EMAIL_REGEX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

  function setPlatform(platform) {
    selectedPlatform = ['android', 'ios', 'both'].includes(platform) ? platform : 'both';
    platformButtons.forEach((btn) => {
      const active = btn.getAttribute('data-platform-choice') === selectedPlatform;
      btn.classList.toggle('is-selected', active);
      btn.setAttribute('aria-checked', String(active));
    });
  }

  function clearFeedback() {
    if (feedbackEl) {
      feedbackEl.textContent = '';
      feedbackEl.classList.remove('is-visible');
    }
    if (emailInput) emailInput.classList.remove('is-invalid');
  }

  function showFeedback(message) {
    if (feedbackEl) {
      feedbackEl.textContent = message;
      feedbackEl.classList.add('is-visible');
    }
    if (emailInput) emailInput.classList.add('is-invalid');
  }

  function openModal(platform, trigger) {
    if (!modal) return;
    triggerElement = trigger || document.activeElement;
    modalOpen = true;
    if (window.__clearXmapsTrail) window.__clearXmapsTrail();

    savedScrollY = window.scrollY;
    document.body.style.position = 'fixed';
    document.body.style.top = `-${savedScrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';

    if (formView) formView.classList.remove('is-hidden');
    if (successView) successView.classList.remove('is-visible');
    clearFeedback();
    setSubmitLabel('Count me in');
    setPlatform(platform || 'both');

    modal.classList.add('is-open');
    modal.setAttribute('aria-hidden', 'false');
    window.setTimeout(() => {
      if (emailInput) emailInput.focus();
    }, 90);
  }

  const creepyButtons = Array.from(document.querySelectorAll('.creepy-btn'));

  function updateCreepyEyes(btn, clientX, clientY) {
    const eyesEl = btn.querySelector('.creepy-eyes');
    if (!eyesEl) return;
    const eyesRect = eyesEl.getBoundingClientRect();
    const eyesCenterX = eyesRect.left + eyesRect.width * 0.5;
    const eyesCenterY = eyesRect.top + eyesRect.height * 0.5;
    const dx = clientX - eyesCenterX;
    const dy = clientY - eyesCenterY;
    const angle = Math.atan2(-dy, dx) + Math.PI * 0.5;
    const visionRangeX = 180;
    const visionRangeY = 75;
    const distance = Math.hypot(dx, dy);
    const x = (Math.sin(angle) * Math.min(distance, visionRangeX)) / visionRangeX;
    const y = (Math.cos(angle) * Math.min(distance, visionRangeY)) / visionRangeY;
    btn.style.setProperty('--px', `${(x * 50).toFixed(2)}%`);
    btn.style.setProperty('--py', `${(y * 50).toFixed(2)}%`);
  }

  function resetCreepyButton(btn) {
    btn.classList.remove('is-peeking');
    btn.style.setProperty('--px', '0%');
    btn.style.setProperty('--py', '0%');
  }

  if (!reducedMotion) {
    creepyButtons.forEach((btn) => {
      btn.addEventListener('mousemove', (e) => {
        btn.classList.add('is-peeking');
        updateCreepyEyes(btn, e.clientX, e.clientY);
      });
      btn.addEventListener(
        'touchstart',
        (e) => {
          btn.classList.add('is-peeking');
          if (e.touches && e.touches[0]) {
            updateCreepyEyes(btn, e.touches[0].clientX, e.touches[0].clientY);
          }
        },
        { passive: true }
      );
      btn.addEventListener(
        'touchmove',
        (e) => {
          if (e.touches && e.touches[0]) {
            updateCreepyEyes(btn, e.touches[0].clientX, e.touches[0].clientY);
          }
        },
        { passive: true }
      );
      btn.addEventListener('pointerdown', (e) => {
        btn.classList.add('is-peeking');
        updateCreepyEyes(btn, e.clientX, e.clientY);
      });
      btn.addEventListener('mouseleave', () => resetCreepyButton(btn));
      btn.addEventListener('focus', () => {
        if (btn.matches(':focus-visible')) btn.classList.add('is-peeking');
      });
      btn.addEventListener('blur', () => resetCreepyButton(btn));
    });
  }

  function closeModal() {
    if (!modal || !modalOpen) return;
    modalOpen = false;
    modal.classList.remove('is-open');
    modal.setAttribute('aria-hidden', 'true');
    creepyButtons.forEach(resetCreepyButton);

    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.left = '';
    document.body.style.right = '';
    window.scrollTo(0, savedScrollY);

    if (triggerElement && typeof triggerElement.focus === 'function') {
      triggerElement.focus();
    }
  }

  function getFocusableElements() {
    if (!modal) return [];
    return Array.from(
      modal.querySelectorAll('button:not([disabled]), input:not([type="hidden"]):not([tabindex="-1"]), a[href]')
    ).filter((el) => el.offsetParent !== null);
  }

  document.querySelectorAll('[data-open-prereg]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      if (!reducedMotion && btn.classList.contains('creepy-btn')) {
        btn.classList.add('is-peeking');
      }
      openModal(btn.getAttribute('data-platform') || 'both', btn);
    });
  });

  platformButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      setPlatform(btn.getAttribute('data-platform-choice') || 'both');
    });
  });

  if (closeBtn) closeBtn.addEventListener('click', closeModal);
  if (doneBtn) doneBtn.addEventListener('click', closeModal);
  if (modal) {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeModal();
    });
  }

  document.addEventListener('keydown', (event) => {
    if (!modalOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key === 'Tab') {
      const focusable = getFocusableElements();
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  function resolveApiUrl() {
    if (window.XMAPS_API_BASE) {
      return `${window.XMAPS_API_BASE.replace(/\/$/, '')}/api/v1/preregistrations`;
    }
    return '/api/v1/preregistrations';
  }

  if (emailInput) {
    emailInput.addEventListener('input', clearFeedback);
  }

  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (isSubmitting || !emailInput || !submitBtn) return;

      const rawEmail = emailInput.value.trim();
      if (!rawEmail || rawEmail.length > 254 || !EMAIL_REGEX.test(rawEmail)) {
        showFeedback('Please enter a valid email address.');
        emailInput.focus();
        return;
      }

      clearFeedback();
      isSubmitting = true;
      submitBtn.disabled = true;
      setSubmitLabel('Joining list...');

      try {
        const res = await fetch(resolveApiUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: rawEmail,
            platform: selectedPlatform,
            consent: true,
            website: trapInput ? trapInput.value : ''
          })
        });

        let payload = null;
        try {
          payload = await res.json();
        } catch {
          payload = null;
        }

        if (!res.ok) {
          const detail = payload && payload.detail ? String(payload.detail) : 'Unable to save registration right now. Please try again.';
          showFeedback(detail);
          submitBtn.disabled = false;
          setSubmitLabel('Retry');
          isSubmitting = false;
          return;
        }

        if (formView) formView.classList.add('is-hidden');
        if (successView) successView.classList.add('is-visible');
        if (deliveryNoteEl) {
          deliveryNoteEl.textContent =
            payload && payload.email_delivery_note
              ? payload.email_delivery_note
              : 'Registration saved persistently.';
        }
        emailInput.value = '';
        submitBtn.disabled = false;
        setSubmitLabel('Count me in');
        isSubmitting = false;
        if (doneBtn) doneBtn.focus();
      } catch {
        showFeedback('Network connection failed. Please check your connection and try again.');
        submitBtn.disabled = false;
        setSubmitLabel('Retry');
        isSubmitting = false;
      }
    });
  }
})();
