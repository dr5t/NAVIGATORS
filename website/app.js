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

  if (!reducedMotion && !isTouchDevice) {
    const parallaxNodes = Array.from(document.querySelectorAll('[data-parallax]')).map((el) => ({
      el,
      speed: parseFloat(el.getAttribute('data-parallax-speed') || '0.05'),
      rot: parseFloat(el.getAttribute('data-parallax-rot') || '0')
    }));
    const photoParallaxNodes = Array.from(document.querySelectorAll('[data-photo-parallax]')).map((el) => ({
      el,
      host: el.closest('svg') || el,
      range: parseFloat(el.getAttribute('data-photo-parallax') || '10')
    }));

    let parallaxScheduled = false;

    function updateParallax() {
      parallaxScheduled = false;
      if (document.hidden || modalOpen) return;

      const vh = window.innerHeight || 900;
      const halfVh = vh * 0.5;

      const elemMeasures = parallaxNodes.map((item) => {
        const rect = item.el.getBoundingClientRect();
        return {
          item,
          visible: rect.bottom >= -120 && rect.top <= vh + 120,
          offset: rect.top + rect.height * 0.5 - halfVh
        };
      });

      const photoMeasures = photoParallaxNodes.map((item) => {
        const rect = item.host.getBoundingClientRect();
        const center = rect.top + rect.height * 0.5 - halfVh;
        const progress = Math.max(-1, Math.min(1, center / halfVh));
        return {
          item,
          visible: rect.bottom >= -120 && rect.top <= vh + 120,
          py: -progress * item.range
        };
      });

      elemMeasures.forEach(({ item, visible, offset }) => {
        if (!visible) return;
        const shift = Math.max(-22, Math.min(22, -offset * item.speed));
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

    function scheduleParallax() {
      if (parallaxScheduled) return;
      parallaxScheduled = true;
      window.requestAnimationFrame(updateParallax);
    }

    window.addEventListener('scroll', scheduleParallax, { passive: true });
    window.addEventListener('resize', scheduleParallax, { passive: true });
    scheduleParallax();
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
  const submitLabel = submitBtn ? submitBtn.querySelector('.modal-submit-text') : null;

  function setSubmitLabel(text) {
    if (!submitBtn) return;
    if (reducedMotion || !submitLabel) {
      if (submitLabel) {
        submitLabel.textContent = text;
      } else {
        submitBtn.textContent = text;
      }
      return;
    }
    if (submitLabel.textContent === text) return;
    submitBtn.classList.add('is-morphing');
    window.setTimeout(() => {
      submitLabel.textContent = text;
      submitBtn.classList.remove('is-morphing');
    }, 110);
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

  function closeModal() {
    if (!modal || !modalOpen) return;
    modalOpen = false;
    modal.classList.remove('is-open');
    modal.setAttribute('aria-hidden', 'true');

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
