(function () {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const targets = document.querySelectorAll('[data-fade]');

  function revealInView() {
    const limit = window.innerHeight + 60;
    targets.forEach((el) => {
      if (el.classList.contains('is-visible')) return;
      if (el.getBoundingClientRect().top <= limit) {
        el.classList.add('is-visible');
      }
    });
  }

  if (reducedMotion || !('IntersectionObserver' in window)) {
    targets.forEach((el) => el.classList.add('is-visible'));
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
      { threshold: 0.04, rootMargin: '0px 0px 40px 0px' }
    );
    targets.forEach((el) => observer.observe(el));
    window.addEventListener('scroll', revealInView, { passive: true });
    revealInView();
  }

  const note = document.getElementById('downloadStatusNote');
  const androidBtn = document.getElementById('downloadAndroidBtn');
  const iosBtn = document.getElementById('downloadIosBtn');

  [
    { el: androidBtn, msg: 'Native Android APK / Google Play package is not yet published in this repository. Official links will appear here once verified builds exist.' },
    { el: iosBtn, msg: 'X MAPS for iOS is currently Coming Soon until a functional native TestFlight or App Store release is available.' }
  ].forEach(({ el, msg }) => {
    if (!el || !note) return;
    const href = el.getAttribute('data-release-url');
    if (href) {
      el.setAttribute('href', href);
    } else {
      el.addEventListener('click', (event) => {
        event.preventDefault();
        note.textContent = msg;
        note.classList.add('is-visible');
      });
    }
  });
})();
