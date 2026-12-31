// Full screen for a drawing and the controls that float over it. The visual
// demo and the missions both use this.
//
// The `stage` element holds the drawing and its controls. It has the class
// `full` while it covers the screen, and `idle` while its controls rest.

const restAfter = 2500;     // Milliseconds without a sign of a person.

const css = `
    :root:has(.full-stage.full) { overflow: hidden; }
    .full-stage.full {
        --left: max(12px, env(safe-area-inset-left)); --right: max(12px, env(safe-area-inset-right));
        --top: max(8px, env(safe-area-inset-top)); --bottom: max(10px, env(safe-area-inset-bottom));
        position: fixed; inset: 0; z-index: 10; width: 100%; height: 100dvh; max-width: none; margin: 0;
        overflow: hidden; touch-action: none; user-select: none; -webkit-user-select: none;
    }
    .full-stage .floats { transition: opacity .12s; }
    .full-stage.idle .floats { opacity: 0; transition-duration: .24s; }
    .full-stage.idle .floats, .full-stage.idle .floats * { pointer-events: none !important; }
    .full-stage.idle canvas { cursor: none !important; }
    @media (prefers-reduced-motion: reduce) { .full-stage .floats { transition: none; } }
`;

//   open()     The stage has just covered the window.
//   close()    The stage is back in the page.
//   busy()     Whether the controls must stay, as while paused.
//   address()  The page's address, where a page changes it during full screen.
export function createFullScreen(stage, {open = () => {}, close = () => {}, busy = () => false,
    address = () => location.href} = {}) {
    if (!document.getElementById('full-stage-style')) {
        const sheet = document.createElement('style');
        sheet.id = 'full-stage-style';
        sheet.textContent = css;
        document.head.append(sheet);
    }
    stage.classList.add('full-stage');
    const held = new Set();     // Pointers now down on the stage.
    let restore = null;         // Set in full screen. Puts the page back as it was.
    let covered = false;        // The browser itself shows the stage alone.
    let floating = false;       // The page's own layout covers the window, with an entry in its history.
    let woke = false;           // The last press found the controls at rest.
    let timer;

    // Any sign of a person brings the controls back.
    function show() {
        stage.classList.remove('idle');
        clearTimeout(timer);
        if (restore) timer = setTimeout(rest, restAfter);
    }
    function rest() {
        const focus = document.activeElement;
        if (!restore) return;
        if (held.size || busy() || (stage.contains(focus) && focus.matches('select, :focus-visible:not(canvas)'))) return show();
        clearTimeout(timer);
        stage.classList.add('idle');
    }

    async function enter() {
        if (restore) return;
        const scroll = [window.scrollX, window.scrollY];
        const from = document.activeElement;
        const meta = document.querySelector('meta[name="viewport"]');
        const width = meta?.content ?? '';
        const behind = [];
        for (let node = stage; node !== document.body; node = node.parentElement) {
            for (const other of node.parentElement.children) {
                if (other !== node && !other.inert) behind.push(other);
            }
        }
        for (const element of behind) element.inert = true;
        if (meta && !width.includes('viewport-fit')) meta.content = width + ', viewport-fit=cover';
        stage.classList.add('full');
        const mine = restore = () => {
            for (const element of behind) element.inert = false;
            if (meta) meta.content = width;
            stage.classList.remove('full', 'idle');
            window.scrollTo(...scroll);
            close();
            if (from?.isConnected && document.activeElement === document.body) from.focus({preventScroll: true});
        };
        open();
        show();
        try {
            await Promise.race([stage.requestFullscreen({navigationUI: 'hide'}),
                new Promise((_, reject) => setTimeout(reject, 1000))]);
        } catch {
            // Missing, refused or silent, as on an iPhone. The stage already
            // fills the window. The Back gesture must leave it too.
            if (restore !== mine) return;
            try {
                history.pushState({fullScreen: true}, '');
                floating = true;
            } catch { /* The button and Escape remain. */ }
        }
        if (restore === mine) show();
    }

    function leave() {
        if (!restore) return;
        // The change event comes back here once the browser has left.
        if (document.fullscreenElement === stage) return void document.exitFullscreen().catch(() => {});
        // The popstate event comes back here.
        if (floating) return history.back();
        finish();
    }
    function finish() {
        const back = restore;
        restore = null;
        floating = false;
        held.clear();
        clearTimeout(timer);
        back();
    }

    window.addEventListener('popstate', event => {
        if (!floating) return;
        // Leaving full screen is not a visit to the page's earlier address.
        event.stopImmediatePropagation();
        history.replaceState(null, '', address());
        finish();
    }, true);
    document.addEventListener('fullscreenchange', () => {
        const shown = document.fullscreenElement === stage;
        // A person can leave before the browser has finished entering.
        if (shown && !restore) document.exitFullscreen().catch(() => {});
        if (covered && !shown && restore) finish();
        covered = shown;
    });

    stage.addEventListener('pointerdown', event => {
        woke = stage.classList.contains('idle');
        if (restore) held.add(event.pointerId);
        show();
    }, true);
    for (const name of ['pointerup', 'pointercancel']) window.addEventListener(name, event => {
        if (held.delete(event.pointerId)) show();
    }, true);
    window.addEventListener('blur', () => held.clear());
    stage.addEventListener('pointermove', event => {
        // A browser can repeat a resting mouse's position by itself.
        if (event.pointerType === 'mouse' && (event.movementX || event.movementY)) show();
    }, true);
    for (const name of ['wheel', 'focusin', 'change']) stage.addEventListener(name, show, {passive: true});
    window.addEventListener('keydown', () => { if (restore) show(); }, true);
    // A control used with a pointer gives up the focus. Space then plays
    // instead of pressing it again. Keyboard focus stays.
    stage.addEventListener('change', ({target}) => {
        if (restore && !target.matches(':focus-visible')) target.blur();
    });
    stage.addEventListener('click', event => {
        if (restore && event.detail) event.target.closest('button')?.blur();
    });

    return Object.freeze({
        get active() { return Boolean(restore); },
        get woke() { return woke; },
        enter, leave, show, rest,
        toggle() { restore ? leave() : void enter(); },
    });
}

// Tell `settled` an element's size in device pixels as [width, height].
// Entering, turning and browser bars pass through sizes in between. After the
// first, give only the size at which the element settles.
export function watchPixels(element, settled) {
    let last, timer;
    const watcher = new ResizeObserver(rows => {
        const {devicePixelContentBoxSize:exact, contentRect} = rows.at(-1);
        // The browser knows how it rounds. An emulated device can report CSS
        // pixels there, so only take a count that rounding explains.
        const counted = exact ? [exact[0].inlineSize, exact[0].blockSize] : [];
        const pixels = [contentRect.width, contentRect.height].map((n, i) => {
            const scaled = n * devicePixelRatio;
            return Math.abs(counted[i] - scaled) < 1 ? counted[i] : Math.round(scaled);
        });
        clearTimeout(timer);
        if (!pixels.every(Boolean) || String(pixels) === String(last)) return;
        const tell = () => settled(last = pixels);
        if (last) timer = setTimeout(tell, 120);
        else tell();
    });
    try { watcher.observe(element, {box: 'device-pixel-content-box'}); }
    catch { watcher.observe(element); }
    return () => { clearTimeout(timer); watcher.disconnect(); };
}
