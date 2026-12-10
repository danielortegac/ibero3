(() => {
  const yearInEcuador = new Intl.DateTimeFormat('es-EC', {
    timeZone: 'America/Guayaquil',
    year: 'numeric'
  });
  function updateCopyright() {
    const year = yearInEcuador.format(new Date());
    for (const label of document.querySelectorAll('[data-ibero-copyright]')) {
      if (label.textContent !== year) label.textContent = year;
    }
  }
  function scheduleRollover() {
    updateCopyright();
    const year = Number(yearInEcuador.format(new Date()));
    const january = Date.parse((year + 1) + '-01-01T00:00:00-05:00');
    // Browsers limit a single timer to about 24 days.
    window.setTimeout(scheduleRollover, Math.min(january - Date.now(), 2147483647));
  }
  scheduleRollover();
  window.addEventListener('pageshow', updateCopyright);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) updateCopyright();
  });
})();
