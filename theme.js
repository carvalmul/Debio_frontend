'use strict';
// Aplicar antes de pintar la página: oscuro por defecto, independientemente del sistema.
(() => {
    const key = 'debio-theme';
    let theme = 'dark';
    try { if (localStorage.getItem(key) === 'light') theme = 'light'; } catch (_) {}
    const apply = (value, save = false) => {
        theme = value === 'light' ? 'light' : 'dark';
        document.documentElement.dataset.theme = theme;
        if (save) { try { localStorage.setItem(key,theme); } catch (_) {} }
        const variant = theme === 'dark' ? 'oscuro' : 'claro';
        document.querySelectorAll('.brand-logo').forEach(img => img.src = `assets/debio-logo-${variant}.svg`);
        document.querySelectorAll('.theme-icon').forEach(img => img.src = `assets/debio-icono-${variant}.svg`);
        const quick = document.getElementById('theme-toggle');
        if (quick) {
            const label = theme === 'dark' ? 'Cambiar a modo día' : 'Cambiar a modo noche';
            quick.setAttribute('aria-label',label); quick.title = label;
            quick.querySelector('.quick-sun').toggleAttribute('hidden',theme !== 'dark');
            quick.querySelector('.quick-moon').toggleAttribute('hidden',theme !== 'light');
        }
        // El favicon negro y transparente es fijo, independiente del tema.
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content',theme === 'dark' ? '#0b1814' : '#f6f8f5');
        document.querySelectorAll('[data-theme-choice]').forEach(button => button.setAttribute('aria-pressed',String(button.dataset.themeChoice === theme)));
        const description = document.getElementById('theme-description');
        if (description) description.textContent = theme === 'dark' ? 'Modo noche' : 'Modo día';
    };
    apply(theme);
    document.addEventListener('DOMContentLoaded',() => {
        apply(theme);
        document.getElementById('theme-toggle')?.addEventListener('click',() => apply(theme === 'dark' ? 'light' : 'dark',true));
        document.querySelectorAll('[data-theme-choice]').forEach(button => button.addEventListener('click',() => apply(button.dataset.themeChoice,true)));
    });
})();
