// Full screen for a drawing and the controls that float over it. The visual
// demo and the missions both use this.
//
// The `stage` element holds the drawing and its controls. It has the class
// `full` while it covers the screen, and `idle` while its controls rest. It
// also has `turned` while the page itself draws it sideways on a phone that
// stays upright.

const restAfter = 2500;     // Milliseconds without a sign of a person.

const css = `
    :root:has(.full-stage.full) { overflow: hidden; }
    .full-stage.full {
        --left: max(12px, env(safe-area-inset-left)); --right: max(12px, env(safe-area-inset-right));
        --top: max(8px, env(safe-area-inset-top)); --bottom: max(10px, env(safe-area-inset-bottom));
        --wide: 100dvw; --high: 100dvh;
        position: fixed; inset: 0; z-index: 10; width: 100%; height: 100dvh; max-width: none; margin: 0;
        overflow: hidden; touch-action: none; user-select: none; -webkit-user-select: none;
    }
    /* A quarter turn to the right. The stage's left side lies along the top of the phone. */
    .full-stage.full.turned {
        --left: max(12px, env(safe-area-inset-top)); --right: max(12px, env(safe-area-inset-bottom));
        --top: max(8px, env(safe-area-inset-right)); --bottom: max(10px, env(safe-area-inset-left));
        --wide: 100dvh; --high: 100dvw;
        inset: 0 auto auto 100%; width: 100dvh; height: 100dvw; transform: rotate(90deg); transform-origin: 0 0;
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
//   faced()    The stage went sideways or upright. With this the stage also
//              follows the phone: it covers the screen when a person turns the
//              phone sideways, and goes back into the page when they turn it upright.
export function createFullScreen(stage, {open = () => {}, close = () => {}, busy = () => false,
    address = () => location.href, faced} = {}) {
    if (!document.getElementById('full-stage-style')) {
        const sheet = document.createElement('style');
        sheet.id = 'full-stage-style';
        sheet.textContent = css;
        document.head.append(sheet);
    }
    stage.classList.add('full-stage');
    // A phone held sideways. No tablet is this low, and half of an upright phone is not this wide.
    const long = 540;
    const held = matchMedia(`(orientation: landscape) and (max-height: 500px) and (min-width: ${long}px)`);
    const touched = matchMedia('(pointer: coarse)');
    const fingers = new Set();  // Pointers now down on the stage.
    let restore = null;         // Set in full screen. Puts the page back as it was.
    let covered = false;        // The browser itself shows the stage alone.
    let floating = false;       // The page's own layout covers the window, with an entry in its history.
    let woke = false;           // The last press found the controls at rest.
    let turned = false;         // The page draws the stage sideways on an upright phone.
    let lying = false;          // The stage was sideways when the page last heard of it.
    let follows = false;        // The stage opened to be sideways. Turning the phone upright closes it.
    let swapping = false;       // The browser gives the stage back to the page's own layout.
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
        if (fingers.size || busy() || (stage.contains(focus) && focus.matches('select, :focus-visible:not(canvas)'))) return show();
        clearTimeout(timer);
        stage.classList.add('idle');
    }

    const sideways = () => Boolean(restore) && (turned || held.matches);
    function face() {
        if (held.matches || !restore) turned = false;
        stage.classList.toggle('turned', turned);
        const before = lying;
        return before !== (lying = sideways());
    }
    function float() {
        floating = true;
        try { history.pushState({fullScreen: true}, ''); }
        catch { floating = false; /* The button and Escape remain. */ }
    }

    // native  Ask the browser for its own full screen first.
    // back    Let the Back gesture leave. A browser ignores this for a stage that
    //         opened without a tap.
    async function enter({native = true, back = true} = {}) {
        if (restore) return;
        const scroll = [window.scrollX, window.scrollY], lay = held.matches;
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
            face();
            window.scrollTo(...scroll);
            // The page has another shape now.
            if (lay !== held.matches) stage.scrollIntoView({block: 'nearest'});
            close();
            if (from?.isConnected && document.activeElement === document.body) from.focus({preventScroll: true});
        };
        face();
        open();
        show();
        try {
            if (!native) throw undefined;
            await Promise.race([stage.requestFullscreen({navigationUI: 'hide'}),
                new Promise((_, reject) => setTimeout(reject, 1000))]);
        } catch {
            // Missing, refused or silent, as on an iPhone. The stage already
            // fills the window. The Back gesture must leave it too.
            if (restore !== mine) return;
            if (back) float();
        }
        if (restore === mine) show();
    }

    // Show the stage sideways on a phone held upright, also where the phone
    // itself is set to stay upright. Android turns its screen in full screen.
    // An iPhone offers no such thing, so there the page turns the stage.
    async function lie() {
        follows = true;
        // A stage that the browser already shows alone must first come back from it.
        const native = Boolean(stage.requestFullscreen && screen.orientation?.lock) || document.fullscreenElement === stage;
        turned = !native;
        if (restore) changed();
        else await enter({native});
        const mine = restore;
        if (!native || !mine || held.matches) return;
        try {
            if (document.fullscreenElement !== stage) throw undefined;
            await screen.orientation.lock('landscape');
        } catch {
            if (restore !== mine || held.matches) return;
            // A browser turns nothing that it shows alone.
            if (document.fullscreenElement === stage) {
                swapping = true;
                await document.exitFullscreen().catch(() => {});
                if (restore !== mine) return;
            }
            if (!floating) float();
            turned = true;
            changed();
        }
    }
    function changed() {
        if (!face()) return;
        if (restore) faced?.();
        show();
    }
    // A person turned the phone sideways. Leave a page alone that shows something else.
    function follow() {
        const typing = document.activeElement?.matches('input:not([type=range], [type=checkbox]), textarea, [contenteditable]');
        const {top, bottom} = stage.getBoundingClientRect();
        if (restore || !touched.matches || typing || bottom <= 0 || top >= innerHeight) return;
        follows = true;
        void enter({back: false});
    }
    if (faced) {
        held.addEventListener('change', () => {
            if (held.matches) follow();
            else if (restore && follows && !turned) return leave();
            changed();
        });
        // Android lets a page have the whole screen without a tap only during
        // this event. It can come before or after the window's new shape.
        window.addEventListener('orientationchange', () => {
            if (!/^landscape/.test(screen.orientation?.type) || Math.min(screen.width, screen.height) > 500) return;
            if (Math.max(innerWidth, innerHeight) < long) return;       // Another app has part of the screen.
            if (!restore) follow();
            else if (follows && !document.fullscreenElement) stage.requestFullscreen?.({navigationUI: 'hide'}).catch(() => {});
        });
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
        floating = turned = follows = false;
        fingers.clear();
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
        // A person can leave before the browser has finished entering, or the
        // page can have turned the stage by then.
        if (shown && (!restore || turned)) {
            swapping = turned;
            document.exitFullscreen().catch(() => {});
        }
        if (covered && !shown && restore && !swapping) finish();
        covered = shown;
        if (!shown) swapping = false;
    });

    stage.addEventListener('pointerdown', event => {
        woke = stage.classList.contains('idle');
        if (restore) fingers.add(event.pointerId);
        show();
    }, true);
    for (const name of ['pointerup', 'pointercancel']) window.addEventListener(name, event => {
        if (fingers.delete(event.pointerId)) show();
    }, true);
    window.addEventListener('blur', () => fingers.clear());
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
        get sideways() { return sideways(); },
        get turned() { return turned; },
        enter: () => enter(), lie, leave, show, rest,
        // A pointer and an element's box on the stage as a person sees it, where the page may have turned it.
        point({clientX:x, clientY:y}) {
            const {top, right} = stage.getBoundingClientRect();
            return turned ? {x: y - top, y: right - x} : {x, y};
        },
        rect(element) {
            const box = element.getBoundingClientRect(), {top, right} = stage.getBoundingClientRect();
            return turned ? {left: box.top - top, top: right - box.right, width: box.height, height: box.width} : box;
        },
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
