// The mission page. It keeps one battle display for its whole life. The
// battle has a clock, and the player can draw any moment of it, so pause,
// speed, the time slider and restart only change the moment the page asks
// for. Planning, playing, editing and full screen all share that display.
import { choices, missions } from './mission_plans.mjs?v=9b3cd77141d516d82e2ff23c2d35eea16ba8b9d46823aec96da18953a1f23eed';
import { atRound, loadPlan } from './mission_plan.mjs?v=9b3cd77141d516d82e2ff23c2d35eea16ba8b9d46823aec96da18953a1f23eed';
import { backendPolicy, interpreterPreset, openRenderer } from './renderer.mjs?v=9b3cd77141d516d82e2ff23c2d35eea16ba8b9d46823aec96da18953a1f23eed';
import { createFullScreen, watchPixels } from './full_screen.mjs?v=9b3cd77141d516d82e2ff23c2d35eea16ba8b9d46823aec96da18953a1f23eed';
import { gestures } from './gestures.mjs?v=9b3cd77141d516d82e2ff23c2d35eea16ba8b9d46823aec96da18953a1f23eed';
import { battleClock, inspection, maxScale, projection, rates, visibleClock } from './mission_view.mjs?v=9b3cd77141d516d82e2ff23c2d35eea16ba8b9d46823aec96da18953a1f23eed';
import { battleNotes, brief, confirmPlanFacts, draw, indexOffers, node, position, reason, survey, token } from './mission_board.mjs?v=9b3cd77141d516d82e2ff23c2d35eea16ba8b9d46823aec96da18953a1f23eed';
import { grounds } from './mission_ground.mjs?v=9b3cd77141d516d82e2ff23c2d35eea16ba8b9d46823aec96da18953a1f23eed';
import { createRonEditor, messageRows } from './ron_editor.mjs?v=9b3cd77141d516d82e2ff23c2d35eea16ba8b9d46823aec96da18953a1f23eed';

const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const query = new URLSearchParams(location.search);
const trace = query.has('trace');

// The gallery's Auto choice: at most ten programs in 1 MiB of source.
const fast = {slots:10, source:1024};
const shares = [1, .75, .5, .35, .25];

async function readBytes(path, signal) {
    const base = new URL(import.meta.url);
    if (base.pathname.endsWith('/web/mission_setup.mjs')) base.pathname = base.pathname.slice(0, -'web/mission_setup.mjs'.length);
    const url = new URL(path, base);
    url.search = new URL(import.meta.url).search;
    // A published address names its exact content. A repeat visit can reuse it.
    const response = await fetch(url, {signal, mode:'same-origin', redirect:'error', cache:url.search ? 'default' : 'no-store'})
        .catch(error => { throw Error(path + ' — ' + error); });
    if (response.url !== url.href || !response.ok) throw Error(path + ' — HTTP ' + response.status);
    return new Uint8Array(await response.arrayBuffer());
}

let runtime;
function loadRuntime() {
    runtime ??= import('./demos-pkg/towers_demos.js?v=67ff43a991c50935fe482981d37d5e56290fd1fec362bb74ca40590c64b1914b').then(async bindings => {
        await bindings.default({module_or_path:new URL('./demos-pkg/towers_demos_bg.wasm?v=67ff43a991c50935fe482981d37d5e56290fd1fec362bb74ca40590c64b1914b', import.meta.url)});
        return bindings;
    });
    // A failed download can succeed on the next try.
    runtime.catch(() => { runtime = undefined; });
    return runtime;
}

const loadCompiler = () => import('./visual_worker.js?v=bbd719a6d8d2222d17c02a31144766c0117aed34d158eb5639c7fba4965cddb0');

const minutes = seconds => Math.floor(seconds/60) + ':' + String(Math.floor(seconds%60)).padStart(2,'0');
const plural = (n,word) => n + ' ' + word + (Number(n)===1 ? '' : 's');
const alive = lives => Number(lives)===1 ? '1 life' : lives + ' lives';

export function mount(selections) {
    const $ = id => document.getElementById(id);
    const theatre = $('theatre'), viewport = $('viewport'), overlay = $('overlay');
    const backend = backendPolicy(navigator.gpu, location.search);
    const interpreter = JSON.stringify(interpreterPreset());
    const life = new AbortController();
    const visible = visibleClock(document,life.signal);
    const clock = battleClock();

    // The display
    let api, stage, canvas, listening, session = 0, restored = -Infinity;
    let camera = inspection(), shown, framing = 'fit', view, native = [0,0], margins;
    const share = {page:undefined, full:1};
    let verified = [], pictured = 0;
    // The mission and its plan
    let key, plan, texts, accepted, fixed, offers, selected, chosen, mark, request;
    let faults, known;          // Cells where no tower can stand, and whether the roads' cells are among them.
    let aim;                    // The cell in question: {cell, by}, and `told` once its words have been shown.
    let cursor;                 // Where the arrow keys go on.
    let past = [];              // The orders before each change of this round, with what Undo then says.
    let before, bought;         // The last tap on a cell, and the last purchase by touch.
    let taught = false;         // Someone has placed a tower by touch since the page opened.
    // The battle
    let mode = 'loading', length, state, untold = [], actors, notes, finish, scrubbing = false, resume = false;
    let roundHeld = false;      // This battle has held its round.
    let coming, planned = 0;    // The round after a held one, and when planning last began.
    const parked = new Map();   // Rounds under way in missions the player has left.
    // Shaders: idle, warming, ready or unavailable
    let boost = 'idle', hold, spare;
    let editor;

    const fullScreen = createFullScreen(theatre,{
        open() { framing = camera.pose[0] > 1 ? 'free' : 'fill'; },
        close() {
            settings(false);
            if (framing==='fill') framing = 'fit';
        },
        follows:true,
        busy:() => mode!=='battle' || !clock.playing || hold || scrubbing || !$('settings').hidden,
        address:() => address(key).href,
    });
    // A line can end only between two of these. There are no enemies yet while planning.
    const tally = ['','near',''].map(kind => node('span',undefined,kind));
    $('tally').append(tally[0],' ',tally[1],' ',tally[2]);
    const text = (element,value) => { if (element.textContent !== value) element.textContent = value; };

    // ── What the page says ──────────────────────────────────────────
    function setMode(next) {
        mode = theatre.dataset.mode = next;
        const planning = next==='plan', battling = next==='battle';
        $('plan').hidden = !planning;
        $('transport').hidden = !battling;
        overlay.hidden = !planning;
        $('battle').hidden = !battling;
        $('orders').hidden = $('guide').hidden = !planning;
        $('source').hidden = !plan;
        $('heading').textContent = battling ? 'Battle notes' : 'Your plan';
        if (!battling) {
            $('result').hidden = true;
            roundHeld = false;
            coming = undefined;
        }
        if (planning) planned = performance.now();
        theatre.toggleAttribute('data-read',false);
        markRounds();
        canvas?.setAttribute('aria-label',planning ?
            'Battlefield. Tap a cell to aim, or use the arrow keys and Enter.' : 'Battle');
        fullScreen.show();
    }

    function veil(title, detail = '', failed = false) {
        const cover = $('veil');
        cover.hidden = title === undefined;
        if (title === undefined) return;
        cover.toggleAttribute('data-failed',failed);
        text(cover.querySelector('strong'),title);
        text(cover.querySelector('p'),detail);
        $('retry').hidden = !failed || !key;
    }

    function say(message, kind) {
        const line = $('status');
        text(line,message);
        line.toggleAttribute('data-refusal',kind==='refusal');
        line.toggleAttribute('data-good',kind==='good');
    }

    // The catalogue's messages in the form the editor shows. `problem` is a refusal without one.
    function messages(rows, problem) {
        const pages = rows.filter(row => row.type==='catalog');
        const sum = name => String(pages.reduce((n,page) => n + BigInt(page[name]),0n));
        const diagnostics = pages.flatMap(page => page.diagnostics);
        const known = diagnostics.some(d => d.severity==='error');
        return {diagnostics,total:sum('total'),omitted:sum('omitted'),
            problem:problem && !known ? {severity:'error',message:problem,place:'',line:null,column:null} : null};
    }
    const refused = report => Error(messageRows(messages(report.rows,report.error))
        .map(row => row.textContent ?? row).join('\n'));
    function diagnostics(rows, problem) {
        const lines = messageRows(messages(rows,problem));
        $('report').hidden = !lines.length;
        $('report').querySelector('div').replaceChildren(...lines);
    }

    // A held round has a tick. The one to play stands out.
    function markRounds() {
        const total = plan?.rounds.length ?? 0, now = total && plan.round + (roundHeld ? 1 : 0);
        for (const list of document.querySelectorAll('.rounds')) {
            list.hidden = !total;
            while (list.children.length > total) list.lastElementChild.remove();
            while (list.children.length < total) list.append(node('li'));
            Array.from(list.children,(mark,i) => {
                text(mark,i < now ? '✓' : String(i+1));
                mark.classList.toggle('held',i < now);
                if (i===now) mark.setAttribute('aria-current','step');
                else mark.removeAttribute('aria-current');
                mark.setAttribute('aria-label','Round ' + (i+1) + (i < now ? ', held' : ''));
            });
        }
        // A screen reader hears the next round's report.
        $('goal').setAttribute('aria-live',total ? 'polite' : 'off');
        text($('scout'),plan?.intent ?? '');
    }

    function counters({rounds,enemies,lives}) {
        const before = Number($('lives').textContent), total = plan?.rounds.length;
        if (total) rounds = (plan.round+1) + ' of ' + total;
        text($('round'),String(rounds));
        text($('enemies'),String(enemies));
        text($('lives'),String(lives));
        ['Round ' + rounds + ' ·',(enemies===1 ? '1 enemy' : enemies + ' enemies') + ' ·',alive(lives)]
            .forEach((words,i) => text(tally[i],words));
        if (mode==='battle' && Number(lives) < before) {
            $('lives').dataset.hit = '';
            setTimeout(() => delete $('lives').dataset.hit,60);
        }
    }

    function stopped(error) {
        // The battle is only a moment on a clock, so a new display can carry
        // on from the same place. Give up if that fails again at once.
        const again = performance.now() - restored < 15000;
        if (trace) console.debug('Towers stopped ' + error);
        if (hold || boost==='ready') $('shaders').value = 'interpreter';
        close();
        if (again || !request) return fail(error);
        restored = performance.now();
        clock.pause();
        share.full = Math.min(share.full,.5);
        veil('Restoring the display');
        void begin();
    }

    function fail(error) {
        close();
        setMode('failed');
        const reason = String(error?.message ?? error);
        veil('The mission stopped',error?.name==='RendererStartupError' ?
            'This browser gave the page no graphics. Close other tabs or try another browser. (' + reason + ')' : reason,true);
    }

    // ── The display ─────────────────────────────────────────────────
    function backing() {
        const part = fullScreen.active ? share.full : share.page;
        // Every current browser can hold 4096 pixels on a side.
        const most = Math.max(...native) * part;
        const fit = part * Math.min(1,4096/most);
        return native.map(n => Math.max(1,Math.round(n*fit)));
    }

    function surface(kind) {
        const made = node('canvas',undefined,kind);
        [made.width,made.height] = backing();
        made.tabIndex = kind ? -1 : 0;
        return made;
    }

    async function open() {
        const mine = ++session;
        canvas = surface();
        viewport.prepend(canvas);
        const owner = await openRenderer(await backend, canvas, (target, webgpu) => {
            target.dataset.backend = webgpu ? 'webgpu' : 'webgl2';
            target.dataset.interpreter = interpreter;
            if (trace) target.dataset.evidence = '';
            return api.open_stage(target);
        }, fresh => { canvas = fresh; }, error => error?.name === 'RendererStartupError');
        if (mine !== session) {
            owner.free();
            return false;
        }
        stage = owner;
        resize();   // The page may have changed its size since.
        verified = [];
        pictured = 0;
        shown = undefined;
        boost = 'idle';
        listen();
        return true;
    }

    function close() {
        session++;
        listening?.abort();
        try { stage?.free(); } catch { /* It has already stopped. */ }
        try { spare?.stage?.free(); } catch { /* It has already stopped. */ }
        spare?.canvas.remove();
        canvas?.remove();
        stage = spare = hold = canvas = shown = undefined;
    }

    // Offer the texts, the towers and the seed. The player checks them all
    // before it changes anything.
    function offer(source, input, edited) {
        const {display} = choices.find(choice => choice.key===key);
        const next = JSON.stringify({...input,offered:source.offers.map(o => o.offered),display});
        if (trace) console.debug('Towers request ' + next);
        const report = JSON.parse(stage.plan(next,edited));
        if (trace) console.debug('Towers plan ' + JSON.stringify(report));
        if (!report.accepted) return report;
        const facts = report.rows.find(row => row.type==='facts');
        const count = facts.pieces.length - input.placements.length;
        if (edited || !fixed) {
            fixed = {...facts,pieces:facts.pieces.slice(0,count)};
            offers = indexOffers(source.offers,facts.offers);
            const lanes = source.ground?.[Math.min(source.round,source.ground.length-1)];
            faults = survey(fixed,lanes);
            known = Boolean(lanes);
            // A display that comes back shows the same plan. Undo still works there.
            if (source!==plan) past = [], cursor = undefined;
        }
        confirmPlanFacts(facts,fixed,input.placements,offers);
        plan = source;
        accepted = input;
        request = next;
        notes = battleNotes(facts);
        length = finish = state = undefined;
        untold = [];
        aim = chosen = undefined;
        if (edited) unboost();
        else spare?.plan?.(next,false);     // An opening display plans the last request.
        return report;
    }

    async function begin() {
        let mine = session;
        try {
            const source = plan ?? await fetchPlan();
            api = await loadRuntime();
            if (mine !== session) return;
            const opening = open();
            mine = session;   // It counts as a new session from the first step.
            if (!await opening) return;
            const report = offer(source,accepted ?? source.compose(source.standing),true);
            if (!report.accepted) throw refused(report);
            diagnostics(report.rows);
            describe();
            // A battle carries on where its last display stopped.
            if (mode === 'battle') rehearse();
            else setMode('plan');
            showPlan();
        } catch (error) {
            if (mine === session) fail(error);
        }
    }

    async function fetchPlan() {
        const kept = parked.get(key);
        if (kept) {
            texts = kept.texts;
            return kept.plan;
        }
        const mine = session, found = new Map();
        const source = await loadPlan(missions,key,async path => {
            const bytes = await readBytes(path,life.signal);
            found.set(path,bytes);
            return bytes;
        });
        const decoder = new TextDecoder();
        // Another mission may have opened since. Its text stays.
        if (mine === session) texts = Array.from(found,([path,bytes]) => ({path,text:decoder.decode(bytes)}));
        // Edited texts have no such table. The player then answers for the roads.
        return atRound({...source,ground:grounds[key]?.rounds});
    }

    function address(plan) {
        const url = new URL(location.href);
        url.searchParams.set('plan',plan);
        return url;
    }

    // Change mission without loading the page, the runtime or a device again.
    async function visit(next, push = true) {
        if (next===key && plan) return;
        // Held rounds wait for the player's return. A finished mission starts afresh.
        const due = roundHeld ? coming : plan;
        if (due?.round) parked.set(key,{plan:due,texts});
        else if (plan) parked.delete(key);
        key = next;
        plan = accepted = fixed = offers = selected = aim = chosen = before = bought = request = undefined;
        length = finish = state = undefined;
        untold = [];
        editor?.dispose();
        editor = undefined;
        $('source').open = false;
        $('prior').textContent = '';
        clock.pause();
        clock.seek(0);
        look(inspection(fullScreen.active ? camera.cover : 1,.5,.5,camera.aspect),fullScreen.active ? 'fill' : 'fit');
        const {title} = menu();
        setMode('loading');
        veil(title,'Preparing the map');
        if (push) {
            history.pushState(null,'',address(key));
        }
        const mine = ++session;
        if (!stage) return begin();
        try {
            const source = await fetchPlan();
            // The veil paints before the catalogue keeps the page busy.
            await new Promise(resolve => setTimeout(resolve,30));
            if (mine !== session) return;
            const report = offer(source,source.compose(source.standing),true);
            if (!report.accepted) throw refused(report);
            diagnostics(report.rows);
            describe();
            setMode('plan');
            showPlan();
        } catch (error) {
            if (mine === session) fail(error);
        }
    }

    function menu() {
        const listed = choices;
        const at = listed.findIndex(choice => choice.key===key);
        const address = choice => './mission.html?' + new URLSearchParams({...Object.fromEntries(query),plan:choice.key});
        $('mission').replaceChildren(...listed.map(choice => new Option(choice.title,choice.key,false,choice.key===key)));
        if (at < 0) {
            const ask = new Option('Choose a mission','',true,true);
            ask.disabled = true;
            $('mission').prepend(ask);
        }
        for (const link of $('previous').parentElement.children) link.hidden = at < 0;
        if (at < 0) return;
        for (const [id,step] of [['previous',-1],['following',1],['next',1]]) {
            const choice = listed[(at+step+listed.length)%listed.length];
            $(id).href = address(choice);
            $(id).title = choice.title;
            $(id).onclick = event => {
                if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                event.preventDefault();
                void visit(choice.key);
            };
            if (id==='next') $(id).textContent = 'Next: ' + choice.title;
            $(id).hidden = listed.length < 2;
        }
        document.title = listed[at].title + ' · Towers';
        text($('caption').querySelector('b'),listed[at].title);
        return listed[at];
    }

    // ── One animation frame ─────────────────────────────────────────
    function turn(now) {
        requestAnimationFrame(turn);
        // There is nothing to draw between two missions.
        if (document.hidden || !stage || !fixed) return;
        const at = visible(now);
        try {
            const moment = hold?.drawing ? hold.at : mode==='battle' ? clock.tick(at) : undefined;
            const pose = hold?.drawing ? [1,.5,.5] : camera.pose;
            const raw = stage.frame(moment,...pose);
            if (raw) observe(JSON.parse(raw),now);
        } catch (error) { return stopped(error); }
        if (spare?.stage) follow(now);
        if (hold && !hold.drawing && --hold.wait <= 0) {
            hold.drawing = true;
            stage.set_shaders(fast.slots,fast.source);
        }
        if (mode==='battle') transport();
        frameRate(now);
    }

    function observe(rows, now) {
        if (trace) console.debug('Towers rows ' + JSON.stringify(rows));
        for (const row of rows) switch (row.type) {
        case 'rewind':
            finish = undefined;
            untold = [];
            notes = battleNotes({...fixed,pieces:[...fixed.pieces,...accepted.placements.map(({key,x,y}) =>
                ({name:offers.get(key).detail.name,cells:[[x,y]]}))]});
            break;
        case 'delivery':
            // A fault leaves no battle to report on.
            state = row.state ?? state;
            untold.push({...row,state});
            break;
        case 'picture': actors = row.details; break;
        case 'offered': case 'repainted':
            pictured++;
            if (hold?.drawing) hold.number = row.number;
            else {
                if (row.type==='offered') tell();
                if (shown !== camera) lay();
            }
            break;
        case 'verified':
            verified.push(now);
            if (hold && row.number >= hold.number) release();
            else if (!hold && !$('veil').hidden) {
                veil();
                afterFirst();
            }
            break;
        case 'finished': case 'cutoff': finish = row; break;
        case 'broken':
            clock.pause();
            diagnostics([],row.reason);
            finish = {type:'broken'};
            break;
        }
    }

    // Counters and notes describe the picture just sent to the display.
    function tell() {
        if (!state) return;
        counters(state);
        if (mode==='plan') return guide();
        let lines = {};
        for (const row of untold.splice(0)) lines = notes(row,actors);
        for (const [id,line] of Object.entries(lines)) text($(id),line);
    }

    function frameRate(now) {
        while (verified.length && now - verified[0] > 1000) verified.shift();
        const moving = mode==='battle' && clock.playing;
        const line = !$('show-fps').checked ? '' : moving ? verified.length + ' fps' : '';
        text($('fps'),line);
        if ($('settings').hidden || !canvas) return;
        text($('display'),[stage.backend(),canvas.width + ' × ' + canvas.height,
            boost==='ready' ? 'Hybrid' : 'Interpreter'].join(' · '));
    }

    // ── Playing ─────────────────────────────────────────────────────
    const icons = {
        play:'<svg class="i" viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z"/></svg>',
        pause:'<svg class="i" viewBox="0 0 24 24"><path d="M6 5h4.2v14H6zM13.8 5H18v14h-4.2z"/></svg>',
    };
    function transport() {
        const {time,playing} = clock;
        const slider = $('seek'), seconds = time/1000, whole = length?.seconds || 1;
        const label = playing || (scrubbing && resume) ? 'Pause' : 'Play';
        const button = $('play');
        if (button.getAttribute('aria-label') !== label) {
            button.setAttribute('aria-label',label);
            button.innerHTML = icons[label.toLowerCase()];
        }
        if (!scrubbing) slider.value = seconds;
        slider.style.setProperty('--at',(100*Math.min(1,seconds/whole)).toFixed(2) + '%');
        slider.setAttribute('aria-valuetext',minutes(seconds) + ' of ' + minutes(whole));
        text($('time').firstChild,minutes(seconds));
        text($('time').lastChild,' / ' + minutes(whole));
        const over = !!finish && time >= clock.end && !scrubbing;
        if ($('result').hidden === over) result(over);
    }

    function result(over) {
        const card = $('result');
        card.hidden = !over;
        if (!over) return;
        const won = finish.result==='Victory', lost = finish.result==='Defeat';
        const {lives} = state;
        card.toggleAttribute('data-loss',!won);
        text(card.querySelector('strong'),won ? 'Victory' : lost ? 'Defeat' :
            finish.type==='broken' ? 'The battle stopped' : 'Undecided');
        text(card.querySelector('p'),finish.type==='broken' ? 'See the mission diagnostics.' :
            (won || lost ? '' : 'Time ran out · ') + alive(lives) + ' left · ' + minutes(length.seconds));
        roundOver(won,Number(lives));
        $('prior').textContent = 'Last battle · ' + card.querySelector('strong').textContent + ' · ' +
            card.querySelector('p').textContent;
        fullScreen.show();
    }

    // With rounds, the card's main button leads on: to the next round, to
    // another try at this one, or from the last one back to the first.
    function roundOver(won, lives) {
        const {round,rounds,reward} = plan, many = rounds.length > 0, last = won && !reward;
        const main = $('onward'), afresh = $('afresh'), now = 'Round ' + (round+1);
        const over = () => enter(plan.first(),'Round 1 again, with a full purse and no towers.');
        main.hidden = !many;
        $('stars').hidden = !many || !last;
        afresh.hidden = !many || won || !round;
        afresh.onclick = lead(over);
        $('again').hidden = !afresh.hidden;
        $('again').classList.toggle('main',!many);
        $('revise').hidden = many;
        if (!many) return;
        roundHeld = won;
        markRounds();
        $('next').hidden = !last;
        const [title,line] = $('result').querySelectorAll('strong,p');
        if (last) {
            const stars = plan.stars(lives,fixed.lives);
            $('stars').setAttribute('aria-label',stars + ' of 3 stars');
            $('stars').replaceChildren(...[1,2,3].map(n => node('i','★',n <= stars ? 'won' : '')));
            text(line,'All ' + rounds.length + ' rounds held · ' + alive(lives) + ' left');
            text(main,'Start over');
            main.onclick = lead(over);
        } else if (won) {
            text(title,now + ' held');
            text(line,'+' + reward + ' coins · ' + alive(lives) + ' left');
            text(main,'Build for round ' + (round+2));
            coming = plan.next(lives,accepted.placements.map(token),fixed.lives);
            main.onclick = lead(() => enter(coming,'Round ' + (round+2) + '. You earned ' + reward + ' coins.'));
        } else {
            text(line,now + ' · ' + line.textContent);
            text(main,'Try round ' + (round+1) + ' again');
            main.onclick = lead(() => {
                revise();
                say(now + ' again, with ' + alive(fixed.lives) + '.','good');
            });
        }
    }

    // The button is about to vanish. Someone on the keyboard goes on at the map.
    const lead = go => ({currentTarget}) => {
        const keyed = currentTarget.matches(':focus-visible');
        go();
        if (keyed) canvas?.focus({preventScroll:true});
    };

    // Play another round. The display stays. It takes the round as a later plan.
    function enter(next, message) {
        if (mode!=='battle' || hold) return;
        fixed = undefined;
        let report;
        try { report = offer(next,next.compose(next.standing),false); }
        catch (error) { return stopped(error); }
        if (!report.accepted) return fail(refused(report));
        clock.pause();
        clock.seek(0);
        diagnostics(report.rows);
        describe();
        setMode('plan');
        showPlan(message,'good');
    }

    // Ticks on the slider: a new round is pale, a lost life is red.
    function marks() {
        const tick = (at,colour) => {
            const p = (100*at/length.seconds).toFixed(2);
            return `linear-gradient(90deg,transparent calc(${p}% - 1px),${colour} 0 calc(${p}% + 1px),transparent 0)`;
        };
        const lines = [...(length.losses ?? []).map(at => tick(at,'#ff9f8d')),
            ...(length.rounds ?? []).filter(at => at > 0).map(at => tick(at,'#ffffffb0'))];
        if (length.seconds > 0 && lines.length) $('seek').style.setProperty('--marks',lines.join(','));
        else $('seek').style.removeProperty('--marks');
    }

    function rehearse() {
        if (length) return;
        length = JSON.parse(stage.rehearse());
        clock.end = length.seconds*1000;
        $('seek').max = String(length.seconds);
        marks();
    }

    function start() {
        if (mode!=='plan' || hold) return;
        rehearse();
        clearAim();
        clock.seek(0);
        clock.play();
        setMode('battle');
    }
    function restart() {
        if (mode!=='battle') return;
        clock.seek(0);
        clock.play();
        fullScreen.show();
    }
    function toggle() {
        if (mode!=='battle' || hold) return;
        if (clock.playing) clock.pause();
        else {
            if (clock.time >= clock.end) clock.seek(0);
            clock.play();
        }
        fullScreen.show();
    }
    function seek(ms) {
        if (mode!=='battle') return;
        clock.seek(Math.min(clock.end,Math.max(0,ms)));
        fullScreen.show();
    }
    function revise() {
        if (mode!=='battle') return;
        clock.pause();
        setMode('plan');
        showPlan();
    }

    const slider = $('seek');
    function grab() {
        if (scrubbing) return;
        scrubbing = true;
        resume = clock.playing;
        clock.pause();
    }
    function drop() {
        if (!scrubbing) return;
        scrubbing = false;
        if (resume && clock.time < clock.end) clock.play();
    }
    slider.addEventListener('pointerdown',grab);
    // A browser moves a slider by a finger's way across the phone's own screen.
    // On a stage that the page turned, that way misses the slider's.
    function slide(event) {
        if (!scrubbing || !fullScreen.turned) return;
        const {left,width} = fullScreen.rect(slider), thumb = 18;
        slider.value = slider.max * (fullScreen.point(event).x-left-thumb/2) / (width-thumb);
        slider.dispatchEvent(new Event('input'));
    }
    for (const name of ['pointerdown','pointermove']) slider.addEventListener(name,slide);
    slider.addEventListener('touchstart',event => { if (fullScreen.turned) event.preventDefault(); },{passive:false});
    slider.addEventListener('input',() => {
        const held = scrubbing, seconds = slider.valueAsNumber;
        grab();
        // The slider moves in hundredths, so its last stop can lie just before the end.
        seek(clock.end/1000-seconds < .01 ? clock.end : seconds*1000);
        // A key press has no release of its own here.
        if (!held && !slider.matches(':active')) drop();
    });
    for (const name of ['pointerup','pointercancel','change','blur']) slider.addEventListener(name,drop);
    $('rate').replaceChildren(...rates.map(rate => new Option(rate + '×',rate,rate===1,rate===1)));
    $('rate').onchange = event => clock.setRate(Number(event.target.value));
    $('play').onclick = toggle;
    $('restart').onclick = $('again').onclick = restart;
    $('edit').onclick = $('revise').onclick = revise;
    $('start').onclick = start;
    $('retry').onclick = () => { veil('Loading mission'); void begin(); };
    $('mission').onchange = event => visit(event.target.value);

    // ── Planning ────────────────────────────────────────────────────
    const detail = key => offers.get(key).detail;
    const short = offer => BigInt(offer.price) - BigInt(accepted.remaining);

    function describe() {
        text($('goal'),plan.intent);
        for (const id of ['round','enemies','lives']) text($(id),'—');
        const seconds = (Number(plan.samples)-1)/60;
        text($('limit'),plural(fixed.lanes,'lane') + ' · Sample limit ' + seconds + ' s');
        selected = plan.offers.find(offer => offer.key===selected?.key) ?? plan.offers[0];
    }

    function guide() {
        const locks = fixed.pieces.map((piece,i) => (i+1) + '. ' + piece.name + ' ' +
            piece.cells.map(([x,y]) => '('+x+', '+y+')').join(' & '));
        const enemies = fixed.stationary.map(({wave},i) => 'E' + (i+1) +
            (state.fixed[i] !== null ? ' is present.' : ' appears in round ' + (wave+1) + '.'));
        text($('guide'),enemies.join(' ') + ' ' + (locks.length ? 'Locked (dashed) · ' + locks.join(', ') + '. ' : '') +
            'Light squares mark free ground. ' + (fixed.blocks.some(block => block.clears != null) ? '× and a number show when a block clears. ' : '') +
            '➤ Entry · ◆ Exit. Numbers show your towers. Keep the lanes open.');
    }

    function hint() {
        const {offer,detail} = offers.get(selected.key);
        return offer.role + ' Reach ' + detail.range + '.';
    }

    function showPlan(message, kind, fresh) {
        const {placements,remaining,budget} = accepted, focus = document.activeElement;
        const card = Array.prototype.indexOf.call($('offers').children,focus);
        $('balance').replaceChildren(remaining,node('span',' of ' + budget + ' left'));
        // Towers from earlier rounds stay where they are.
        const built = plan.standing.length, turn = plan.rounds.length && plan.round+1;
        $('undo').disabled = !past.length;
        $('clear').disabled = placements.length <= built;
        $('clear').title = built ? 'Remove the towers of this round' : 'Remove every tower';
        $('clear').setAttribute('aria-label',$('clear').title);
        text($('start'),turn ? 'Start round ' + turn : 'Start battle');
        $('offers').replaceChildren(...Array.from(offers.values(),({offer,detail}) => {
            const button = node('button');
            button.setAttribute('aria-pressed',String(selected===offer));
            button.setAttribute('aria-disabled',String(short(offer) > 0n));
            const line = node('span',undefined,'line');
            line.append(node('span',detail.name),node('span',offer.price,'price'));
            button.append(line,node('small',detail.kind + ' · reach ' + detail.range));
            button.onclick = () => choose(offer);
            return button;
        }));
        $('orders').replaceChildren(...placements.map((item,i) => {
            const li = node('li',(i+1) + '. ' + detail(item.key).name + ' ' + position(item));
            const find = node('button','Find','quiet'), remove = node('button','Remove','quiet');
            find.setAttribute('aria-label','Find tower ' + (i+1));
            remove.setAttribute('aria-label','Remove tower ' + (i+1));
            find.onclick = () => { bring([item.x,item.y]); pick(i); };
            remove.onclick = () => dismiss(i);
            li.append(find,i < built ? node('small','Stays') : remove);
            return li;
        }));
        text($('command'),['node scripts/plan_mission.mjs',key,...placements.map(token),...plan.flags].join(' '));
        $('script').hidden = false;
        $('place').hidden = true;
        say(message ?? hint(),kind);
        if (shown) lay(fresh);
        // A button that has just gone leaves the keyboard on the map, and a new card takes the place of the old one.
        if (card >= 0) $('offers').children[card].focus({preventScroll:true});
        else if (focus?.matches('button') && (!focus.isConnected || focus.disabled || focus.hidden)) canvas?.focus({preventScroll:true});
    }

    // Keep the aim, so that the reach of each tower can be compared in one place.
    function choose(offer) {
        const kept = aim?.by!=='mouse' && aim;
        selected = offer;
        clearAim();
        showPlan(short(offer) > 0n ? detail(offer.key).name + ' costs ' + offer.price + '. You need ' +
            short(offer) + ' more.' : undefined,short(offer) > 0n ? 'refusal' : undefined);
        if (kept) point(kept.cell,kept.by);
    }

    // What floats over the map, in the overlay's own frame.
    function floats() {
        const {left,top} = fullScreen.rect(overlay);
        return [...document.querySelectorAll('#caption > *,.cluster,#plan')].filter(el => el.checkVisibility()).map(el => {
            const box = fullScreen.rect(el);
            return {left:box.left-left,top:box.top-top,width:box.width,height:box.height};
        });
    }

    // Draw the board for the camera of the picture on the display. `fresh` is the price of a tower just placed.
    function lay(fresh) {
        shown = camera;
        const rect = {left:0,top:0,width:viewport.clientWidth,height:viewport.clientHeight};
        const map = camera.rectangle(rect);
        // The artwork ends at the map's edge. Cover what lies beyond. The picture still takes every touch there.
        const beyond = [map.top,rect.width-map.left-map.width,rect.height-map.top-map.height,map.left]
            .map(n => Math.max(0,n).toFixed(1) + 'px').join(' ');
        if (margins !== beyond) $('margins').style.borderWidth = margins = beyond;
        if (mode!=='plan' || !fixed) return;
        view = projection(fixed,camera);
        mark = draw(overlay,view,fixed,accepted.placements,
            {built:plan.standing.length,fresh,faults,known,box:fullScreen.rect(overlay),avoid:floats});
        show();
    }

    // What would happen to the chosen tower in this cell, as far as the page knows.
    function verdict(cell) {
        const fault = faults.get(String(cell));
        if (fault) return {kind:'refused',note:brief(fault,fixed),line:reason(fault,fixed,fault.error)};
        const debt = short(selected), {name} = detail(selected.key);
        if (debt > 0n) return {kind:'dear',note:debt + (debt===1n ? ' more coin needed' : ' more coins needed'),
            line:name + ' costs ' + selected.price + '. You need ' + debt + ' more.'};
        return {kind:'aim',note:aim?.by==='touch' && !aim.carried && !taught ? 'Tap again to place' : undefined};
    }

    // Mark the aim and the tower in question. `again` answers a press with a movement.
    function show(again) {
        const marks = [], reach = key => detail(key).range/fixed.cell;
        if (chosen !== undefined) {
            const {key,x,y} = accepted.placements[chosen];
            marks.push({cell:[x,y],kind:'chosen',reach:reach(key)});
        }
        const {kind,note} = aim ? verdict(aim.cell) : {};
        if (aim) marks.push({cell:aim.cell,kind:kind==='dear' ? 'aim dear' : kind,reach:kind==='refused' ? 0 : reach(selected.key),
            note:aim.told ? note : undefined,gap:aim.carried ? 44 : aim.by==='touch' ? 14 : 8,again});
        mark?.(marks);
        if (kind) theatre.dataset.aim = kind;
        else delete theatre.dataset.aim;
    }

    function clearAim() {
        aim = chosen = undefined;
        $('place').hidden = true;
        show();
    }
    // A mouse that leaves a cell takes its aim along, and not the tower that someone has picked.
    function unhover() {
        if (aim?.by!=='mouse') return;
        if (!aim.told && chosen===undefined) say(hint());
        aim = undefined;
        show();
    }

    function act(label, fn, main) {
        const button = $('place');
        button.hidden = false;
        button.classList.toggle('main',!!main);
        text(button,label);
        button.onclick = fn;
    }

    function at(cell) {
        return accepted.placements.findIndex(({x,y}) => x===cell[0] && y===cell[1]);
    }

    // Aim at a cell and say at once what would happen there. The player is not asked.
    function point(cell, by, {pressed = false, carried = false} = {}) {
        // A tower that someone has picked keeps its words and its button while a mouse looks around.
        const looking = by==='mouse' && !pressed && chosen!==undefined;
        if (!looking) {
            chosen = undefined;
            $('place').hidden = true;
        }
        aim = {cell,by,carried,told:pressed || by!=='mouse'};
        if (by!=='mouse' || pressed) cursor = cell;
        if (looking) return show();
        const {kind,line} = verdict(cell), {name} = detail(selected.key), [x,y] = cell, here = name + ' ' + position({x,y}) + ' · ';
        if (kind==='aim') {
            say(here + selected.price + ' · ' + -short(selected) + ' left after.' + ({touch:' Tap again to place it.',key:' Press Enter to place it.'}[by] ?? ''));
            if (by!=='mouse') act('Place · ' + selected.price,() => place(cell,by),true);
        } else if (kind==='refused') say((by==='key' ? position({x,y}) + ' ' : '') + line,'refusal');
        else say(pressed ? line : here + 'You need ' + short(selected) + ' more.','refusal');
        show(pressed && kind!=='aim');
        if (!pressed || kind==='aim') return;
        if (kind==='dear') shake($('balance'));
        if (by==='touch') navigator.vibrate?.(30);
    }
    function shake(element) {
        element.classList.remove('again');
        void element.offsetWidth;
        element.classList.add('again');
    }

    // Place a tower where the aim is, or show again why not.
    function press(cell, by) {
        if (verdict(cell).kind==='aim') place(cell,by);
        else point(cell,by,{pressed:true});
    }

    function pick(index) {
        clearAim();
        chosen = index;
        const {key,x,y} = accepted.placements[index];
        const {offer,detail:{name}} = offers.get(key);
        cursor = [x,y];
        show();
        if (index < plan.standing.length) return say(name + ' ' + position({x,y}) + ' stays from an earlier round. ' + offer.role);
        say(name + ' ' + position({x,y}) + '. ' + offer.role);
        act('Remove · +' + offer.price,() => dismiss(index));
    }

    // Order these towers. `undone` is what Undo says when it takes this step back.
    function change(tokens, message, {undone, cell, by} = {}) {
        if (mode!=='plan' || !stage) return false;
        const old = accepted.placements.map(token);
        let input;
        try { input = plan.compose(tokens); }
        catch (error) { say(String(error.message ?? error),'refusal'); return false; }
        let report;
        try { report = offer(plan,input,false); }
        catch (error) { stopped(error); return false; }
        if (report.accepted) {
            if (undone) past.push({tokens:old,undone});
            diagnostics(report.rows);
            showPlan(message,'good',cell && selected.price);
            return true;
        }
        const denied = report.rows.find(row => row.type==='setup' && row.placement)?.placement;
        if (!denied) diagnostics(report.rows,report.error);
        if (denied && cell) {
            // The player knows better than the page. Remember its answer.
            faults.set(String(cell),{...denied,error:report.error});
            lay();
            point(cell,by,{pressed:true});
        } else {
            clearAim();
            say(denied ? reason(denied,fixed,report.error) : report.error,'refusal');
        }
        return false;
    }

    function place(cell, by) {
        const [x,y] = cell, {name} = detail(selected.key), {price} = selected;
        cursor = cell;
        return change([...accepted.placements.map(token),token({key:selected.key,x,y})],name + ' ' + position({x,y}) + ' placed.',
            {undone:name + ' removed. ' + price + ' refunded.',cell,by});
    }
    function dismiss(index) {
        if (index < plan.standing.length) return;
        const {key} = accepted.placements[index], {name} = detail(key);
        change(accepted.placements.filter((_,i) => i!==index).map(token),
            name + ' removed. ' + offers.get(key).offer.price + ' refunded.',{undone:name + ' is back.'});
    }
    // The mission's name and the marks over the map bring its words back.
    for (const part of $('caption').querySelectorAll('b,.rounds')) part.onclick = () => theatre.toggleAttribute('data-read');
    $('undo').onclick = () => {
        const step = past.pop();
        if (step && !change(step.tokens,step.undone) && stage) past.push(step);
    };
    $('clear').onclick = () => {
        const gone = accepted.placements.length-plan.standing.length;
        change(plan.standing,plan.standing.length ? 'The towers of this round removed.' : 'Every tower removed.',
            {undone:gone===1 ? 'The tower is back.' : 'Your ' + gone + ' towers are back.'});
    };

    // ── Camera, touch and keys ──────────────────────────────────────
    function look(next, kind = 'free') {
        framing = kind;
        camera = next;
        const [scale] = camera.pose;
        theatre.toggleAttribute('data-close',scale > 1);
        text($('scale'),Math.round(scale*100) + '%');
        $('closer').disabled = scale >= maxScale;
        $('wider').disabled = scale <= 1;
        const whole = scale > 1 || camera.cover < 1.02;
        $('frame').hidden = scale <= 1 && camera.cover < 1.02;
        text($('frame'),whole ? 'Fit' : 'Fill');
        $('frame').setAttribute('aria-label',whole ? 'Show the whole map' : 'Fill the screen');
    }
    const zoom = (factor,u,v) => look(camera.zoom(Math.min(maxScale,Math.max(1,camera.pose[0]*factor)),u,v));
    function reframe(u, v) {
        // One control: the whole map, or the map filling the view.
        if (camera.pose[0] > 1) look(inspection(1,.5,.5,camera.aspect),'fit');
        else if (camera.cover >= 1.02) look(camera.zoom(camera.cover,u,v),'fill');
        else look(camera.zoom(2,u,v));
    }
    $('frame').onclick = () => reframe();
    $('closer').onclick = () => zoom(1.25);
    $('wider').onclick = () => zoom(.8);

    const box = () => fullScreen.rect(viewport);
    function cellAt(event) {
        const {x,y} = fullScreen.point(event);
        return view?.hit(box(),x,y) ?? null;
    }

    function listen() {
        listening?.abort();
        listening = new AbortController();
        const {signal} = listening;
        gestures(canvas,{
            camera:() => camera,
            move:next => { if (next!==camera) look(next); },
            viewport:box, point:fullScreen.point,
            enabled:() => !hold && (mode==='plan' || mode==='battle'),
            press() {
                overlay.querySelector('.aim')?.classList.add('held');
                theatre.toggleAttribute('data-read',mode==='plan');
            },
            cancel() { overlay.querySelector('.held')?.classList.remove('held'); },
            tap(event,count,held) {
                if (mode==='battle') {
                    if (count===2) {
                        const {left,top,width,height} = box(), {x,y} = fullScreen.point(event);
                        return reframe((x-left)/width,(y-top)/height);
                    }
                    if (!fullScreen.woke) fullScreen.rest();
                    return;
                }
                const mouse = event.pointerType==='mouse', first = before, {x,y} = fullScreen.point(event);
                before = undefined;
                // The second half of a double click on a button that has just gone, or a click that closed the settings.
                if (event.timeStamp-planned < 400 || event===closing) return;
                // Hurried fingers tap on after a purchase, also while the player still works on it.
                if (!mouse && bought && event.timeStamp < bought.until && Math.hypot(x-bought.x,y-bought.y) <= 24) return;
                const cell = cellAt(event);
                // The second of two quick taps often lands beside the first. It means the same cell.
                if (count===2 && !mouse && first) return buy(first);
                if (!cell) {
                    clearAim();
                    return say('Choose a cell inside the grid.','refusal');
                }
                const own = at(cell);
                if (own >= 0) return count===2 ? undefined : pick(own);
                if (mouse) return press(cell,'mouse');
                // A finger that rested here was about to move the aim.
                if (same(aim?.cell,cell) && aim.by!=='mouse') return held > 500 ? show() : buy(cell);
                before = cell;
                point(cell,'touch',{pressed:true});
                function buy(cell) {
                    const count = accepted.placements.length;
                    press(cell,'touch');
                    if (accepted.placements.length > count) taught = Boolean(bought = {x,y,until:performance.now()+250});
                }
            },
            hover(event) {
                if (mode!=='plan') return;
                const cell = cellAt(event);
                if (!cell || at(cell) >= 0) unhover();
                else if (aim?.by!=='mouse' || !same(aim.cell,cell)) point(cell,'mouse');
            },
            // A finger near the aim moves it, where the finger has nothing else to do. Lifting buys nothing.
            grab(event) {
                if (mode!=='plan' || event.pointerType==='mouse' || aim?.by!=='touch') return;
                if (![1,-1].every(way => same(camera.pan(way,way).pose,camera.pose))) return;
                const {left,top,width,height} = box(), {x,y} = fullScreen.point(event);
                const [u,v,w,h] = view.layout({width,height}).cell(...aim.cell), from = [left+u+w/2,top+v+h/2], {cell:first} = aim;
                if (Math.hypot(x-from[0],y-from[1]) > 30) return;
                const go = cell => { if (at(cell) < 0) point(cell,'touch',{carried:true}); };
                return {
                    move(dx,dy) {
                        const cell = view.hit({left,top,width,height},from[0]+dx,from[1]+dy);
                        if (cell && !same(aim?.cell,cell)) go(cell);
                    },
                    drop(kept) { if (aim) point(kept ? aim.cell : first,'touch'); },
                };
            },
        },signal);
        canvas.addEventListener('pointerleave',unhover,{signal});
        canvas.addEventListener('keydown',event => {
            if (mode!=='plan' || event.ctrlKey || event.altKey || event.metaKey) return;
            const step = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
            if (step) {
                const cell = cursor ? cursor.map((v,i) => Math.max(0,Math.min(fixed.grid[i]-1,v+step[i]))) :
                    fixed.grid.map(n => Math.floor(n/2));
                bring(cell);
                if (at(cell) >= 0) pick(at(cell));
                else point(cell,'key');
            } else if (event.key==='Enter' || event.key===' ') {
                if (event.repeat) return;
                if (aim) press(aim.cell,'key');
                else if (chosen !== undefined) dismiss(chosen);
            } else if (event.key==='Escape') {
                cursor = undefined;
                if (!aim && chosen===undefined) return;
                clearAim();
                event.stopPropagation();
            } else return;
            event.preventDefault();
        },{signal});
    }

    // Pan only when the cell is out of view.
    function bring(cell) {
        const {width,height} = box();
        const [left,top,w,h] = projection(fixed,camera).layout({left:0,top:0,width,height}).cell(...cell);
        if (left >= 0 && top >= 0 && left+w <= width && top+h <= height) return;
        look(camera.pan((left+w/2)/width-.5,(top+h/2)/height-.5));
    }

    document.addEventListener('keydown',event => {
        if (event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
        const {target} = event;
        if (event.key==='Escape') {
            if (!$('settings').hidden) return settings(false);
            if (fullScreen.active && !document.fullscreenElement) return fullScreen.leave();
        }
        if (target.closest?.('input:not(#seek),select,textarea,[contenteditable]')) return;
        const pressed = target.closest?.('button,a,summary');
        const sample = 1000/60;
        const step = ms => { clock.pause(); seek(clock.time+ms); };
        const action = {
            ' ':() => { if (pressed || mode!=='battle') return false; toggle(); },
            f:() => { fullScreen.toggle(); }, r:restart,
            '+':() => zoom(1.25), '=':() => zoom(1.25), '-':() => zoom(.8), 0:() => look(inspection(1,.5,.5,camera.aspect),'fit'),
            ArrowLeft:() => { if (mode!=='battle' || target===slider) return false; seek(clock.time-1000); },
            ArrowRight:() => { if (mode!=='battle' || target===slider) return false; seek(clock.time+1000); },
            ',':() => step(-sample), '.':() => step(sample),
        }[event.key.length===1 ? event.key.toLowerCase() : event.key];
        if (action && action() !== false) event.preventDefault();
        fullScreen.show();
    });

    // ── Full screen and size ────────────────────────────────────────
    function resolutions() {
        const list = $('resolution'), mine = fullScreen.active ? 'full' : 'page';
        const [w,h] = native;
        list.replaceChildren(...shares.map(part => new Option(Math.round(part*100) + '% · ' +
            Math.round(w*part) + ' × ' + Math.round(h*part),part,false,part===share[mine])));
    }
    $('resolution').onchange = event => {
        share[fullScreen.active ? 'full' : 'page'] = Number(event.target.value);
        resize();
    };

    function resize() {
        if (!stage) return;
        const [w,h] = backing();
        stage.resize(w,h);
        spare?.stage?.resize(w,h);
    }

    function fit(pixels) {
        native = pixels;
        // On the page, start near one pixel per CSS pixel, as the gallery does.
        share.page ??= shares.reduce((best,part) =>
            Math.abs(part-1/devicePixelRatio) < Math.abs(best-1/devicePixelRatio) ? part : best);
        const {width,height} = box(), aspect = width/height;
        if (Math.abs(aspect-camera.aspect) > 1e-6 || framing!=='free') {
            const next = camera.reshape(aspect);
            look(framing==='fill' ? inspection(next.cover,...camera.pose.slice(1),aspect) :
                framing==='fit' ? inspection(1,.5,.5,aspect) : next,framing);
        }
        resolutions();
        resize();
        if (shown) lay();
    }
    watchPixels(viewport,fit);
    $('enter').onclick = fullScreen.enter;
    $('leave').onclick = fullScreen.leave;
    $('turn').onclick = fullScreen.lie;
    window.addEventListener('popstate',() => {
        const next = new URLSearchParams(location.search).get('plan') ?? choices[0].key;
        if (next!==key) void visit(next,false);
    });

    function settings(open) {
        $('settings').hidden = !open;
        $('gear').setAttribute('aria-expanded',String(open));
        fullScreen.show();
    }
    $('gear').onclick = () => settings($('settings').hidden);
    let closing;    // The press that closed the settings. It does nothing else.
    viewport.addEventListener('pointerdown',event => {
        if ($('settings').hidden) return;
        closing = event;
        settings(false);
    },true);

    // ── Shaders ─────────────────────────────────────────────────────
    // The gallery's Auto rule. The interpreter draws at once. Where the
    // browser can compile without holding up the page, Hybrid is prepared on
    // a second display and takes over when it is ready. Elsewhere Auto stays
    // with the interpreter, and only a choice of Hybrid may pause to compile.
    async function afterFirst() {
        const choice = $('shaders').value;
        if (choice==='interpreter' || boost!=='idle') return boosted();
        const {canCompileLive} = await loadCompiler();
        if (boost!=='idle' || !stage) return;
        if (canCompileLive(stage.backend(),navigator.userAgent,globalThis.GPUDevice?.prototype)) return warm();
        if (choice==='hybrid') return prepare();
        boosted();
    }

    function boosted() {
        const auto = $('shaders').value==='auto';
        text($('shader-note'),boost==='unavailable' ? 'Hybrid did not work here. The interpreter draws this mission.' :
            boost==='warming' ? 'Interpreter active · Preparing Hybrid' :
            auto && boost==='idle' ? 'Interpreter active · Hybrid needs a short pause in this browser.' : '');
        theatre.toggleAttribute('data-fast',boost==='ready');
    }

    // New mission texts can bring other shader programs.
    function unboost() {
        if (boost==='ready') stage.set_shaders(0,fast.source);
        if (spare) spare.stale = true;
        hold = undefined;
        boost = 'idle';
        boosted();
        veil('Preparing the map');
    }

    // Compile here, behind a cover. The shaders suit the busiest moment.
    function prepare() {
        if (hold || boost==='ready' || !stage || !state) return;
        rehearse();
        hold = {at:length.busiest*1000, resume:clock.playing, wait:3, number:Infinity};
        clock.pause();
        settings(false);
        veil('Compiling Hybrid shaders');
    }
    function release() {
        const {resume} = hold;
        hold = undefined;
        boost = 'ready';
        boosted();
        veil();
        shown = undefined;
        if (resume) clock.play();
    }
    $('shaders').onchange = event => {
        if (hold || !stage) return;
        const choice = event.target.value;
        if (choice==='interpreter') {
            if (boost==='ready') stage.set_shaders(0,fast.source);
            if (spare) spare.stale = true;
            boost = 'idle';
            return boosted();
        }
        if (boost==='ready' || boost==='warming') return;
        boost = 'idle';
        void afterFirst();
    };

    async function warm() {
        if (spare) return;
        const mine = session;
        boost = 'warming';
        boosted();
        const {enableAsyncPipelines} = await loadCompiler();
        if (mine !== session || boost!=='warming') return;
        const under = surface('spare');
        const next = spare = {canvas:under, phase:'opening', number:Infinity};
        under.dataset.backend = 'webgpu';
        under.dataset.interpreter = interpreter;
        const getContext = under.getContext.bind(under);
        let device, context;
        under.getContext = (name,...args) => {
            context = getContext(name,...args);
            const configure = context.configure.bind(context);
            context.configure = options => { configure(options); device = options.device; };
            return context;
        };
        viewport.prepend(under);
        try {
            const opened = await api.open_stage(under);
            delete under.getContext;
            if (context) delete context.configure;
            if (next!==spare) return opened.free();
            next.stage = opened;
            opened.resize(...backing());
            next.plan = (request,edited) => opened.plan(request,edited);
            enableAsyncPipelines(device);
            opened.set_shaders(fast.slots,fast.source);
            opened.plan(request,true);
            rehearse();
            next.at = length.busiest*1000;
            next.phase = 'warming';
        } catch (error) {
            if (next===spare) dismantle(error);
        }
    }

    // Drive the second display until it shows the same moment as the first.
    function follow() {
        try {
            const joining = spare.phase==='joining';
            const moment = joining ? mode==='battle' ? clock.time : undefined : spare.at;
            const raw = spare.stage.frame(moment,...(joining ? camera.pose : [1,.5,.5]));
            if (!raw) return;
            const rows = JSON.parse(raw);
            for (const [i,row] of rows.entries()) {
                if (row.type==='offered' || row.type==='repainted') spare.number = Math.min(spare.number,row.number);
                if (row.type!=='verified' || row.number < spare.number) continue;
                // Ending a display while it compiles stalls every other one.
                if (spare.stale) return dismantle();
                if (joining) {
                    changeOver();
                    return observe(rows.slice(i+1),performance.now());
                }
                spare.phase = 'joining';
                spare.number = Infinity;
                break;
            }
        } catch (error) { dismantle(error); }
    }

    function changeOver() {
        const old = {stage,canvas};
        ({stage,canvas} = spare);
        spare = undefined;
        canvas.className = '';
        canvas.tabIndex = 0;
        listen();
        shown = undefined;
        look(camera.pan(0,0),framing);
        old.stage.free();
        old.canvas.remove();
        boost = 'ready';
        boosted();
    }

    function dismantle(error) {
        if (trace && error) console.debug('Towers spare ' + error);
        const stale = spare?.stale;
        try { spare?.stage?.free(); } catch { /* It has already stopped. */ }
        spare?.canvas.remove();
        spare = undefined;
        boost = stale ? 'idle' : 'unavailable';
        boosted();
        if (stale) void afterFirst();
    }

    // ── The mission's own text ──────────────────────────────────────
    const encoder = new TextEncoder();
    async function compile() {
        const mine = editor, files = editor.files();
        const byPath = new Map(files.map(file => [file.path,file.text]));
        let edited;
        try { edited = await loadPlan(missions,key,path => encoder.encode(byPath.get(path))); }
        catch (error) { return mine.report(messages([],String(error.message ?? error))); }
        if (editor !== mine) return;
        if (!stage) return mine.report(messages([],'The display is not ready.'));
        const kept = accepted.placements.map(token);
        let source = plan.again(edited), input, note = '';
        const empty = () => (source = plan.again(edited,[])).compose([]);
        try { input = source.compose(kept); }
        catch { input = empty(); note = 'Your towers no longer fit the budget, so the plan is empty.'; }
        let report = offer(source,input,true);
        if (!report.accepted && input.placements.length && report.rows.some(row => row.type==='setup' && row.placement)) {
            note = 'Your towers no longer fit the map, so the plan is empty.';
            input = empty();
            report = offer(source,input,true);
        }
        const result = messages(report.rows,report.error);
        if (report.accepted) result.problem = {severity:'note',message:'Mission compiled. ' + note,place:'',line:null,column:null};
        mine.report(result);
        if (report.accepted) {
            texts = files;
            clock.pause();
            clock.seek(0);
            describe();
            setMode('plan');
            showPlan(note || 'Mission compiled.',note ? 'refusal' : 'good');
            diagnostics(report.rows);
        }
    }
    $('source').addEventListener('toggle',() => {
        if (!$('source').open || editor || !texts) return;
        const revert = node('button','Undo changes');
        revert.title = 'Back to the last mission that compiled';
        revert.onclick = () => editor.setFiles(texts);
        $('editor').replaceChildren(revert);
        editor = createRonEditor($('editor'),{files:texts,compile,active:() => $('source').open});
    });

    // ── Life of the page ────────────────────────────────────────────
    window.addEventListener('pagehide',() => { clock.pause(); close(); });
    window.addEventListener('pageshow',event => {
        if (!event.persisted) return;
        veil('Restoring the display');
        void begin();
    });
    try {
        if (selections.length < 2 && selections.every(name => choices.some(choice => choice.key===name)))
            key = selections[0] ?? choices[0].key;
        const first = menu();
        // The first battle can ask for its size before the watcher tells it.
        fit([viewport.clientWidth,viewport.clientHeight].map(n => Math.round(n*devicePixelRatio)));
        requestAnimationFrame(turn);
        if (!first) throw Error('Select exactly one mission.');
        // Fetch the player while the mission's text arrives.
        loadRuntime().catch(() => {});
        veil(first.title,'Preparing the map');
        void begin();
    } catch (error) { fail(error); }
}
