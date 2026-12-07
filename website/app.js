(function () {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isTouch = window.matchMedia('(hover: none), (pointer: coarse)').matches;

  const scrollBlocks = document.querySelectorAll('[data-scroll-block]');
  function revealVisibleBlocks() {
    const thresholdY = window.innerHeight + 80;
    scrollBlocks.forEach((block) => {
      if (block.classList.contains('is-visible')) return;
      if (block.getBoundingClientRect().top <= thresholdY) {
        block.classList.add('is-visible');
      }
    });
  }

  if (reducedMotion || !('IntersectionObserver' in window)) {
    scrollBlocks.forEach((block) => block.classList.add('is-visible'));
  } else {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.02, rootMargin: '0px 0px 80px 0px' }
    );
    scrollBlocks.forEach((block) => observer.observe(block));
    window.addEventListener('scroll', revealVisibleBlocks, { passive: true });
    window.addEventListener('resize', revealVisibleBlocks, { passive: true });
    revealVisibleBlocks();
  }

  const navLinksWrap = document.getElementById('navLinks');
  const navIndicator = document.getElementById('navIndicator');
  const navAnchors = navLinksWrap ? Array.from(navLinksWrap.querySelectorAll('.nav-link')) : [];

  function moveIndicator(targetLink) {
    if (!navIndicator || !navLinksWrap || !targetLink) return;
    const parentRect = navLinksWrap.getBoundingClientRect();
    const linkRect = targetLink.getBoundingClientRect();
    if (linkRect.width === 0) return;
    navIndicator.style.width = `${linkRect.width}px`;
    navIndicator.style.transform = `translateX(${linkRect.left - parentRect.left}px)`;
    navIndicator.style.opacity = '1';
  }

  function updateActiveNav() {
    if (!navAnchors.length) return;
    const scrollPos = window.scrollY + 140;
    let active = navAnchors[0];
    navAnchors.forEach((link) => {
      const hash = link.getAttribute('href');
      if (!hash || !hash.startsWith('#')) return;
      const target = document.querySelector(hash);
      if (target && target.offsetTop <= scrollPos) {
        active = link;
      }
    });
    moveIndicator(active);
  }

  if (navAnchors.length && navIndicator) {
    updateActiveNav();
    window.addEventListener('scroll', updateActiveNav, { passive: true });
    window.addEventListener('resize', updateActiveNav, { passive: true });
    navAnchors.forEach((link) => {
      link.addEventListener('click', () => moveIndicator(link));
    });
  }

  const navToggle = document.getElementById('navToggle');
  const mobileDrawer = document.getElementById('mobileDrawer');
  if (navToggle && mobileDrawer) {
    navToggle.addEventListener('click', () => {
      const open = mobileDrawer.classList.toggle('is-open');
      navToggle.setAttribute('aria-expanded', String(open));
    });
    mobileDrawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        mobileDrawer.classList.remove('is-open');
        navToggle.setAttribute('aria-expanded', 'false');
      });
    });
  }

  const simRoad = document.getElementById('simRoadRoute');
  const simArrow = document.getElementById('simArrow');
  const simDot = document.getElementById('simDot');
  const simPill = document.getElementById('simStatePill');
  const simLabel = document.getElementById('simStageLabel');
  const simGnssArc = document.getElementById('simGnssArc');
  const simGnssLock = document.getElementById('simGnssLock');
  const simReplayBtn = document.getElementById('simReplayBtn');

  let simStart = performance.now();
  const SIM_DURATION = 9000;

  function renderSimulation(now) {
    if (!simRoad || !simArrow) return;
    const totalLen = simRoad.getTotalLength();
    const progress = reducedMotion ? 0.65 : ((now - simStart) % SIM_DURATION) / SIM_DURATION;
    const dist = Math.min(totalLen, Math.max(0, progress * totalLen));
    const pt = simRoad.getPointAtLength(dist);
    const ahead = simRoad.getPointAtLength(Math.min(totalLen, dist + 2));
    const angle = (Math.atan2(ahead.y - pt.y, ahead.x - pt.x) * 180) / Math.PI + 90;

    simArrow.setAttribute('transform', `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) rotate(${angle.toFixed(1)})`);

    if (progress < 0.22) {
      if (simPill) {
        simPill.textContent = 'GNSS ACTIVE';
        simPill.classList.remove('is-dr');
      }
      if (simLabel) simLabel.textContent = '1. Navigation starts with satellite lock';
      if (simDot) simDot.classList.remove('showcase-dot--lost');
      if (simGnssArc) simGnssArc.setAttribute('opacity', '1');
      if (simGnssLock) simGnssLock.setAttribute('opacity', '0');
    } else if (progress < 0.36) {
      if (simPill) {
        simPill.textContent = 'GNSS LOST';
        simPill.classList.add('is-dr');
      }
      if (simLabel) simLabel.textContent = '2. GNSS unavailable inside signal shadow';
      if (simDot) simDot.classList.add('showcase-dot--lost');
      if (simGnssArc) simGnssArc.setAttribute('opacity', '0.2');
      if (simGnssLock) simGnssLock.setAttribute('opacity', '0');
    } else if (progress < 0.72) {
      if (simPill) {
        simPill.textContent = 'DEAD RECKONING';
        simPill.classList.remove('is-dr');
      }
      if (simLabel) simLabel.textContent = '3–4. Dead reckoning tracks estimated route';
      if (simDot) simDot.classList.remove('showcase-dot--lost');
      if (simGnssArc) simGnssArc.setAttribute('opacity', '0.2');
      if (simGnssLock) simGnssLock.setAttribute('opacity', '0');
    } else if (progress < 0.86) {
      if (simPill) {
        simPill.textContent = 'GNSS REACQUIRING';
        simPill.classList.add('is-dr');
      }
      if (simLabel) simLabel.textContent = '5. Signal returns at exit — verifying fixes';
      if (simDot) simDot.classList.remove('showcase-dot--lost');
      if (simGnssArc) simGnssArc.setAttribute('opacity', '0.85');
      if (simGnssLock) simGnssLock.setAttribute('opacity', '0.5');
    } else {
      if (simPill) {
        simPill.textContent = 'SIGNAL VALIDATED';
        simPill.classList.remove('is-dr');
      }
      if (simLabel) simLabel.textContent = '6. Recovered signal validated to destination';
      if (simDot) simDot.classList.remove('showcase-dot--lost');
      if (simGnssArc) simGnssArc.setAttribute('opacity', '1');
      if (simGnssLock) simGnssLock.setAttribute('opacity', '1');
    }

    if (!reducedMotion) {
      requestAnimationFrame(renderSimulation);
    }
  }

  if (simRoad && simArrow) {
    requestAnimationFrame(renderSimulation);
  }

  if (simReplayBtn && !reducedMotion) {
    const heroNodes = [
      '.site-frame--animate',
      '.hero-brand-chip',
      '.brand-trace-path',
      '.mask-word',
      '.btn--hero-1',
      '.btn--hero-2',
      '.reveal-up',
      '.badge-pop-1',
      '.badge-pop-2',
      '.badge-pop-3'
    ];
    simReplayBtn.addEventListener('click', () => {
      simStart = performance.now();
      const nodes = document.querySelectorAll(heroNodes.join(','));
      nodes.forEach((node) => {
        node.style.animation = 'none';
      });
      void document.body.offsetHeight;
      nodes.forEach((node) => {
        node.style.animation = '';
      });
    });
  }

  const scrollRouteSection = document.getElementById('how-it-works');
  const scrollRoutePath = document.getElementById('scrollRoutePath');
  const scrollRouteMarker = document.getElementById('scrollRouteMarker');
  const parallaxImgs = Array.from(document.querySelectorAll('[data-parallax]'));
  let rafTick = false;

  function updateScrollEffects() {
    rafTick = false;
    const vh = window.innerHeight;

    if (scrollRouteSection && scrollRoutePath && !reducedMotion) {
      const len = scrollRoutePath.getTotalLength();
      const rect = scrollRouteSection.getBoundingClientRect();
      const raw = (vh * 0.85 - rect.top) / (rect.height + vh * 0.45);
      const t = Math.min(1, Math.max(0.08, raw));
      scrollRoutePath.style.strokeDasharray = `${len}`;
      scrollRoutePath.style.strokeDashoffset = `${len * (1 - t)}`;
      if (scrollRouteMarker) {
        const pt = scrollRoutePath.getPointAtLength(len * t);
        scrollRouteMarker.setAttribute('cx', pt.x.toFixed(1));
        scrollRouteMarker.setAttribute('cy', pt.y.toFixed(1));
      }
    }

    if (!reducedMotion && !isTouch && parallaxImgs.length) {
      parallaxImgs.forEach((img) => {
        const rect = img.parentElement.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > vh) return;
        const centerOffset = (rect.top + rect.height / 2 - vh / 2) / vh;
        img.style.setProperty('--parallax-y', `${(centerOffset * -18).toFixed(1)}px`);
      });
    }
  }

  if (scrollRoutePath && reducedMotion) {
    const len = scrollRoutePath.getTotalLength();
    scrollRoutePath.style.strokeDasharray = `${len}`;
    scrollRoutePath.style.strokeDashoffset = '0';
  }

  if (!reducedMotion) {
    window.addEventListener(
      'scroll',
      () => {
        if (!rafTick) {
          rafTick = true;
          requestAnimationFrame(updateScrollEffects);
        }
      },
      { passive: true }
    );
    updateScrollEffects();
  }

  const downloadButtons = [
    { btnId: 'heroAndroidBtn', statusId: 'heroDownloadStatus', label: 'Android' },
    { btnId: 'heroIosBtn', statusId: 'heroDownloadStatus', label: 'iOS' },
    { btnId: 'sectionAndroidBtn', statusId: 'sectionDownloadStatus', label: 'Android' },
    { btnId: 'sectionIosBtn', statusId: 'sectionDownloadStatus', label: 'iOS' }
  ];

  downloadButtons.forEach(({ btnId, statusId, label }) => {
    const btn = document.getElementById(btnId);
    const box = document.getElementById(statusId);
    if (!btn || !box) return;
    const releaseUrl = btn.getAttribute('data-release-url');
    if (releaseUrl) {
      btn.setAttribute('href', releaseUrl);
    } else {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        box.textContent =
          label === 'Android'
            ? 'Android native APK / Google Play release link is pending verification and not yet published in this repository.'
            : 'iOS native TestFlight / App Store release is not yet available and remains Coming Soon.';
        box.classList.add('is-visible');
      });
    }
  });

  document.querySelectorAll('.faq-trigger').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const expanded = trigger.getAttribute('aria-expanded') === 'true';
      const panelId = trigger.getAttribute('aria-controls');
      const panel = panelId ? document.getElementById(panelId) : null;
      trigger.setAttribute('aria-expanded', String(!expanded));
      if (panel) panel.classList.toggle('is-open', !expanded);
    });
  });
})();
