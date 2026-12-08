(function () {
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
    }, 360);
    window.setTimeout(() => {
      finishPreloader();
    }, 920);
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
    const minHold = new Promise((resolve) => window.setTimeout(resolve, 520));
    const maxTimeout = window.setTimeout(startStaircaseExit, 1650);
    Promise.all([criticalAssets, minHold]).then(() => {
      window.clearTimeout(maxTimeout);
      startStaircaseExit();
    });
  }

  const fadeTargets = document.querySelectorAll('[data-fade]');
  function revealVisibleSections() {
    const thresholdY = window.innerHeight + 50;
    fadeTargets.forEach((el) => {
      if (el.classList.contains('is-visible')) return;
      if (el.getBoundingClientRect().top <= thresholdY) {
        el.classList.add('is-visible');
      }
    });
  }

  if (reducedMotion || !('IntersectionObserver' in window)) {
    fadeTargets.forEach((el) => el.classList.add('is-visible'));
  } else {
    const fadeObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            fadeObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.05, rootMargin: '0px 0px 40px 0px' }
    );
    fadeTargets.forEach((el) => fadeObserver.observe(el));
    window.addEventListener('scroll', revealVisibleSections, { passive: true });
    revealVisibleSections();
  }

  const trailLayer = document.getElementById('cursorTrailLayer');
  const trailImages = [
    { src: './assets/photos/trail/trail-01.webp', shape: 'is-portrait' },
    { src: './assets/photos/trail/trail-02.webp', shape: 'is-landscape' },
    { src: './assets/photos/trail/trail-03.webp', shape: 'is-landscape' },
    { src: './assets/photos/trail/trail-04.webp', shape: 'is-square' },
    { src: './assets/photos/trail/trail-05.webp', shape: 'is-portrait' },
    { src: './assets/photos/trail/trail-06.webp', shape: 'is-landscape' },
    { src: './assets/photos/trail/trail-07.webp', shape: 'is-portrait' },
    { src: './assets/photos/trail/trail-08.webp', shape: 'is-portrait' },
    { src: './assets/photos/trail/trail-09.webp', shape: 'is-landscape' },
    { src: './assets/photos/trail/trail-10.webp', shape: 'is-square' }
  ];

  let modalOpen = false;

  if (trailLayer && !reducedMotion && !isTouchDevice) {
    const POOL_SIZE = 20;
    const MAX_VISIBLE = 7;
    const pool = [];
    let poolIndex = 0;
    let zCounter = 1;
    let lastX = null;
    let lastY = null;
    let prevDirX = 0;
    let prevDirY = 0;
    let idleTimer = null;

    for (let i = 0; i < POOL_SIZE; i += 1) {
      const item = trailImages[i % trailImages.length];
      const img = document.createElement('img');
      img.className = `cursor-trail-img ${item.shape}`;
      img.alt = '';
      img.decoding = 'async';
      img.src = item.src;
      trailLayer.appendChild(img);
      pool.push({ el: img, active: false, timer: null });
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

      const len = Math.hypot(dx, dy) || 1;
      const nx = dx / len;
      const ny = dy / len;
      const rotDeg = Math.max(-9, Math.min(9, nx * 7.5 - ny * 2.5));

      zCounter = zCounter >= 30 ? 1 : zCounter + 1;
      slot.active = true;
      slot.el.style.zIndex = String(zCounter);
      slot.el.style.setProperty('--tx', `${Math.round(x)}px`);
      slot.el.style.setProperty('--ty', `${Math.round(y)}px`);
      slot.el.style.setProperty('--rot-start', `${(rotDeg * 0.4).toFixed(2)}deg`);
      slot.el.style.setProperty('--rot', `${rotDeg.toFixed(2)}deg`);
      slot.el.style.setProperty('--rot-end', `${(rotDeg * 1.25).toFixed(2)}deg`);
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
      const baseThreshold = Math.max(42, Math.min(58, window.innerWidth / 25));
      const hasPrevDir = prevDirX !== 0 || prevDirY !== 0;
      const dot = hasPrevDir && dist > 0 ? (dx * prevDirX + dy * prevDirY) / dist : 1;
      const threshold = dot < 0.25 ? baseThreshold * 0.58 : baseThreshold;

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
      submitBtn.textContent = 'Joining list...';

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
          submitBtn.textContent = 'Retry';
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
        submitBtn.textContent = 'Count me in';
        isSubmitting = false;
        if (doneBtn) doneBtn.focus();
      } catch {
        showFeedback('Network connection failed. Please check your connection and try again.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Retry';
        isSubmitting = false;
      }
    });
  }
})();
