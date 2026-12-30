import { choices, missions } from './mission_plans.mjs?v=030564abdc7af956608392370ac7b187b5ee72264ab8ff5eba9745db81d04097';
import { loadPlan, planLink } from './mission_plan.mjs?v=030564abdc7af956608392370ac7b187b5ee72264ab8ff5eba9745db81d04097';

const width = 960, height = 768;

// Use the issued camera on each axis. Test the original pointer against
// projected client edges, without a second conversion of that pointer.
export function projection({ grid:[cols,rows], cell, center:[cx,cy], zoom,
    display='top-down', origin, pitch:spacing, extent }) {
    const pitched = display === 'pitched';
    if ((!pitched && display !== 'top-down') ||
        (pitched && (!same(extent,[width,height]) || ![origin,spacing].every(pair =>
            Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite)))))
        throw Error('Missing or unsupported mission geometry.');
    const worldHeight = height / zoom, worldWidth = worldHeight * width / height;
    function axis(count, center, span, size, d) {
        // Keep the original rounding order on top-down shared boundaries.
        // The pitched transform supplies the two exact backing-plane steps.
        const scale = size / span;
        const pitch = pitched ? spacing[d]*size/extent[d] : cell * scale;
        const edge = pitched ? i => (origin[d] + i*spacing[d])*size/extent[d]
            : i => size/2 + (i*cell - center)*scale;
        if (!(pitch > 0 && Number.isFinite(pitch) && edge(0) < edge(1) &&
              edge(count-1) < edge(count))) return null;

        function index(start, value) {
            let i = Math.floor((value-start-edge(0)) / pitch);
            if (start + edge(i) > value) i--;
            else if (start + edge(i+1) <= value) i++;
            if (i >= 0 && i < count && start + edge(i) <= value && value < start + edge(i+1)) return i;
        }
        return {edge,pitch,index};
    }

    function layout({width:w,height:h}) {
        if (![w,h].every(v => Number.isFinite(v) && v > 0)) return null;
        const x = axis(cols,cx,worldWidth,w,0), y = axis(rows,cy,worldHeight,h,1);
        if (!x || !y) return null;
        return {
            cell(i,j) { return [x.edge(i),y.edge(j),x.pitch,y.pitch]; },
            foot([u,v]) { return [(width/2+(u-cx)*zoom)*w/width,(height/2+(v-cy)*zoom)*h/height]; },
            hit(left,top,u,v) {
                if (!(left+x.edge(0) < left+x.edge(1) && left+x.edge(cols-1) < left+x.edge(cols) &&
                      top+y.edge(0) < top+y.edge(1) && top+y.edge(rows-1) < top+y.edge(rows))) return null;
                const i = x.index(left,u), j = y.index(top,v);
                return i === undefined || j === undefined ? null : [i,j];
            },
        };
    }
    const backing = layout({width,height});
    if (![cols,rows].every(n => Number.isSafeInteger(n) && n > 0) || !backing ||
        backing.cell(0,0).some(v => v < 0) ||
        backing.cell(cols,rows)[0] > width || backing.cell(cols,rows)[1] > height)
        throw Error('Cannot distinguish cells in this view');
    return {
        cell:backing.cell, layout,
        hit(rect, x, y) {
            const {left,top,width:w,height:h} = rect;
            if (![left,top,w,h,x,y].every(Number.isFinite) || w <= 0 || h <= 0 ||
                left + w <= left || top + h <= top ||
                x < left || y < top || x >= left + w || y >= top + h) return null;
            return layout(rect)?.hit(left,top,x,y) ?? null;
        },
    };
}

// Preparation supplies one detail for each requested offer, in order.
export function indexOffers(offers, details) {
    if (details.length !== offers.length) throw Error('Offer count differs from the mission.');
    const index = new Map();
    offers.forEach((offer,i) => {
        const detail = details[i];
        if (detail.id !== offer.offered) throw Error('Unexpected tower for ' + offer.key);
        index.set(offer.key,{offer,detail});
    });
    return index;
}

// Successful preparation includes both the authored pieces and the new
// purchases. Never infer locks from the total length of the latest list.
export function confirmPlanFacts(facts, initial, orders, offers) {
    const count = initial.pieces.length;
    if (facts.pieces.length !== count+orders.length ||
        !same({...facts,pieces:facts.pieces.slice(0,count)},initial))
        throw Error('The starting map or locked pieces changed.');
    for (const [i,{key,x,y}] of orders.entries()) {
        const piece = facts.pieces[count+i];
        if (piece.id !== offers.get(key).offer.offered ||
            !same(piece.cells,[[x,y]]) || !same(piece.footprint,[1,1]))
            throw Error('The displayed tower differs from addition ' + (i+1));
    }
}

function preparation(attempt) {
    const names = ['delivery','picture','offered','issued','verified'];
    const observed = attempt.rows.filter(r => names.includes(r.type));
    if (!attempt.facts || !same(observed.map(r => r.type),names) ||
        observed[0].phase !== 'Setup' || observed[0].index !== null || attempt.state.reached !== 0 ||
        !observed.slice(1).every(r => r.number === 1))
        throw Error('Setup did not deliver one verified starting picture.');
}

const edges = ['left','top','width','height'];
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);

// Keep the complete board transform and the viewport clip separate.
// Scrollbars and borders are not part of the visible client area.
function measure(canvas) {
    const port = document.getElementById('viewport');
    const box = canvas.getBoundingClientRect();
    const frame = port.getBoundingClientRect();
    const rect = Object.fromEntries(edges.map(k => [k,box[k]]));
    const left = frame.left + port.clientLeft, top = frame.top + port.clientTop;
    const clip = {left,top,width:port.clientWidth,height:port.clientHeight};
    if (!canvas.isConnected || canvas.width !== width || canvas.height !== height ||
        [rect,clip].some(r => !edges.every(k => Number.isFinite(r[k])) || r.width <= 0 || r.height <= 0)) return null;
    return {rect,clip,scroll:[scrollX,scrollY,port.scrollLeft,port.scrollTop]};
}

function unobstructed(canvas, box, x, y) {
    if (!box) return false;
    const {left,top,width,height} = box.clip;
    return x >= left && y >= top && x < left+width && y < top+height &&
        document.elementFromPoint(x,y) === canvas;
}

// Listen through each whole gesture. Capture lets us see a release after
// departure; it does not authorize spending beyond the original cell.
function gestures(canvas, signal, ready, pointAt, show, resize) {
    const live = {signal, capture:true};
    let pending;
    const cancel = () => { pending = undefined; };
    const stale = () => { cancel(); show(null); };
    function sample(e) {
        const box = measure(canvas);
        if (unobstructed(canvas,box,e.clientX,e.clientY)) return {
            box, point:pointAt(box.rect,e.clientX,e.clientY),
        };
    }
    function matches(e, hit) {
        return hit && pending.id === e.pointerId && same(pending.box,hit.box) &&
            same(pending.point,hit.point) && Math.hypot(e.clientX-pending.x,e.clientY-pending.y) <= 6;
    }
    window.addEventListener('pointerdown', e => {
        cancel();
        if (!ready() || !e.isPrimary || e.button !== 0) return stale();
        if (e.target !== canvas) return;
        const hit = sample(e);
        if (!hit) return stale();
        pending = {...hit,id:e.pointerId,x:e.clientX,y:e.clientY};
        canvas.setPointerCapture(e.pointerId);
        show(hit);
    },live);
    window.addEventListener('pointermove', e => {
        if (!ready()) return cancel();
        if (pending) {
            if (!matches(e,sample(e))) stale();
        } else if (e.target === canvas && e.pointerType === 'mouse' && !e.buttons) {
            show(sample(e),false,true);
        }
    },live);
    window.addEventListener('pointerup', e => {
        if (!pending) return;
        const hit = sample(e);
        if (!ready() || !canvas.hasPointerCapture(e.pointerId) || !matches(e,hit)) return stale();
        cancel();
        show(hit,true);
    },live);
    window.addEventListener('pointercancel', stale, live);
    canvas.addEventListener('lostpointercapture', () => { if (pending) stale(); },live);
    for (const name of ['resize','scroll']) window.addEventListener(name, stale, live);
    window.addEventListener('blur', stale, {signal});
    document.addEventListener('visibilitychange', stale, live);
    let last = measure(canvas);
    const observer = new ResizeObserver(() => {
        const now = measure(canvas);
        if (!signal.aborted && !same(now,last)) {
            last = now;
            cancel();
            resize();
        }
    });
    observer.observe(canvas);
    observer.observe(document.getElementById('viewport'));
    signal.addEventListener('abort', () => observer.disconnect(), {once:true});
    return cancel;
}

async function readBytes(path, signal) {
    const base = new URL(import.meta.url);
    if (base.pathname.endsWith('/web/mission_setup.mjs')) base.pathname = base.pathname.slice(0, -'web/mission_setup.mjs'.length);
    const url = new URL(path, base);
    url.search = new URL(import.meta.url).search;
    const response = await fetch(url, {signal, mode:'same-origin', redirect:'error', cache:'no-store'})
        .catch(error => { throw Error(path + ' — ' + error); });
    if (response.url !== url.href || !response.ok) throw Error(path + ' — HTTP ' + response.status);
    return new Uint8Array(await response.arrayBuffer());
}

function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    return el;
}
function token({key,x,y}) { return key + '@' + x + ',' + y; }
function position({x,y}) { return '(' + x + ', ' + y + ')'; }
function draw(overlay, view, facts, additions) {
    const [cols,rows] = facts.grid;
    const part = document.createDocumentFragment();
    const layout = view.layout(overlay.getBoundingClientRect());
    if (!layout) {
        overlay.replaceChildren();
        return () => {};
    }
    function mark([x,y], kind, text, [w,h] = [1,1]) {
        const [left,top,dx,dy] = layout.cell(x,y);
        const item = node('span', text, kind);
        item.style.left = left + 'px';
        item.style.top = top + 'px';
        item.style.width = dx*w + 'px';
        item.style.height = dy*h + 'px';
        part.append(item);
        return item;
    }
    const [,,dx,dy] = layout.cell(0,0);
    // Keep the actual course visible under a fine direction guide. The
    // runner still decides whether a construction footprint is legal.
    for (const route of facts.paths) {
        const points = route.map(layout.foot);
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns,'svg');
        svg.setAttribute('width','100%');
        svg.setAttribute('height','100%');
        svg.style.position = 'absolute';
        const line = document.createElementNS(ns,'polyline');
        line.setAttribute('points',points.join(' '));
        line.setAttribute('fill','none');
        line.setAttribute('stroke','#fff4be88');
        line.setAttribute('stroke-dasharray','4 4');
        svg.append(line);
        part.append(svg);
        for (const [side,symbol,[x,y]] of [['entry','➤',points[0]],['exit','◆',points.at(-1)]]) {
            const badge = node('span',symbol,'route '+side);
            badge.style.left = x+'px';
            badge.style.top = y+'px';
            if (side==='entry') {
                const [a,b] = points[1];
                badge.style.rotate = Math.atan2(b-y,a-x)+'rad';
            }
            part.append(badge);
        }
    }
    if (dx >= 5 && dy >= 5) {
        for (let i = 0; i <= cols; i++) mark([i,0], 'column', '', [0,rows]);
        for (let j = 0; j <= rows; j++) mark([0,j], 'row', '', [cols,0]);
    }
    for (const point of facts.terrain) mark(point, 'block', '×');
    for (const block of facts.blocks) for (const point of block.cells)
        mark(point, 'block', block.clears == null ? '×' : '×' + (block.clears+1));
    for (const piece of facts.pieces) for (const point of piece.cells)
        mark(point, 'fixed', '', piece.footprint);
    // An authored stationary enemy may have no visible art. Keep the
    // centre open for any real actor, and distinguish future appearances.
    facts.stationary.forEach(({foot},i) => {
        const [x,y] = layout.foot(foot);
        const ring = mark([0,0], 'stationary', '');
        ring.style.left = x-dx/2+'px';
        ring.style.top = y-dy/2+'px';
        ring.style.borderRadius = '50%';
        ring.style.border = '2px dotted #ffb693';
        const label = node('b','E' + (i+1));
        label.style.cssText = 'position:absolute; bottom:100%; color:#ffbf9a; font-size:12px';
        ring.append(label);
    });
    additions.forEach(({x,y},i) => mark([x,y],'addition','').append(node('b',i+1)));
    overlay.replaceChildren(part);
    return (point,kind,reach) => {
        for (const hint of overlay.querySelectorAll('.refused,.aim,.reach')) hint.remove();
        if (point) {
            if (reach > 0) {
                const [x,y] = point;
                mark([x+.5-reach,y+.5-reach],'reach','',[reach*2,reach*2]);
            }
            mark(point,kind,kind === 'refused' ? '!' : '');
            overlay.append(part);
        }
    };
}

function reason(p, facts, error) {
    switch (p.problem) {
    case 'Route': return 'This cell touches lane ' + (p.lane+1) + '. Keep the route open.';
    case 'Terrain': return 'This terrain cannot support a tower.';
    case 'Block': return 'Block ' + (p.block+1) + ' occupies this cell.';
    case 'Overlap': {
        const owner = facts.pieces[p.owner];
        if (owner) {
            const which = p.owner_pylon == null ? '' : ' pylon ' + (p.owner_pylon+1);
            return 'Locked ' + owner.name + which + ' here. See fixed piece ' + (p.owner+1) + '.';
        }
        return 'Already occupied by addition ' + (p.owner - facts.pieces.length + 1) + '.';
    }
    default: return String(error);
    }
}

function attempt(id, stream, canvas) {
    const controller = new AbortController();
    const {signal} = controller;
    const pending = () => new Promise((resolve,reject) => {
        signal.throwIfAborted();
        const abort = () => { cancelAnimationFrame(handle); reject(signal.reason); };
        function step(now) {
            if (document.hidden) { handle = requestAnimationFrame(step); return; }
            signal.removeEventListener('abort',abort);
            resolve(now);
        }
        let handle = requestAnimationFrame(step);
        signal.addEventListener('abort',abort,{once:true});
    });
    return {
        stream, signal, canvas, pending,
        trace(kind, raw) {
            console.debug('Towers plan ' + [id,stream,kind,performance.now(),raw].join(' '));
        },
        retire() {
            if (signal.aborted) return;
            controller.abort();
            this.display?.free();
        },
    };
}

// A separate account per paid order. Keep a fizzle visible when a later
// escape concerns another enemy. Towers keep their issued IDs throughout.
export function battleNotes(facts) {
    const towers = new Map();
    const stamp = e => e.time.toFixed(2)+' s · ';
    const amount = x => Number(x.toFixed(2));
    let lives, interruption='', exit='', action='', effect='';
    return ({state,events}, actors) => {
        if (lives === undefined) {
            lives = state.lives;
            for (const [i,id] of state.towers.entries()) {
                const {name,cells} = facts.pieces[i];
                towers.set(id,name+' ('+cells[0].join(',')+')');
            }
        }
        let shot, hit, kills=0;
        for (const e of events) {
            const time=stamp(e);
            switch (e.kind) {
            case 'TowerFizzle':
                interruption=time+towers.get(e.tower)+' lost its target.';
                break;
            case 'TowerFire': {
                const n=e.target_ids.length;
                shot=time+towers.get(e.tower)+(n===0 ? ' fired at an empty lane' :
                    n===1 ? ' fired at #'+e.target_ids[0] : ' hit '+n+' targets');
                break;
            }
            case 'EffectApplied':
                if (e.axis==='Damage') hit=amount(e.impact.magnitude)+' damage';
                if (e.axis==='Speed') {
                    const {inverse,duration}=e.impact;
                    effect=time+'#'+e.entity+(inverse ? ' sped up' : ' slowed')+
                        (duration ? ' for '+amount(duration)+' s' : '');
                }
                break;
            case 'EffectExpired':
                if (e.axis==='Speed') effect=time+'Speed effect ended on #'+e.entity;
                break;
            case 'PositionSnap':
                effect=time+'#'+e.entity+' snapped back '+amount(e.old_progress-e.new_progress);
                break;
            case 'Death': kills++; break;
            case 'EnemyEscape': {
                const cost=lives-state.lives;
                exit=time+'#'+e.entity+' escaped'+(cost?' · '+cost+(cost===1?' life':' lives')+' lost':'');
                break;
            }
            }
        }
        lives=state.lives;
        if (shot || hit || kills)
            action=[shot,hit,kills && kills+' stopped'].filter(Boolean).join(' · ');
        const health=actors.filter(a=>!towers.has(a.id)).slice(0,4)
            .map(a=>'#'+a.id+' · '+amount(a.hp)+'/'+amount(a.max_hp)+' HP').join('   ');
        const charging=actors.filter(a=>towers.has(a.id) && a.charge_progress>0)
            .map(a=>towers.get(a.id)+' '+Math.round(100*a.charge_progress)+'%').join(' · ');
        return {health,charging:charging && 'Charging · '+charging,action,effect,interruption,exit};
    };
}

export function mount(selections) {
    const $ = id => document.getElementById(id);
    for (const choice of choices) {
        const link = planLink(choice);
        if (selections.length === 1 && selections[0] === choice.key) link.setAttribute('aria-current','page');
        $('missions').append(link);
    }
    let api, plan, accepted, selected, offers, fixed, view, prior;
    let active, confirmed, serial = 0, revision = 0;
    let aim, cursor, zoom = 1, generation = 0, interrupted = false;
    const contacts = new Set();
    const port = $('viewport');
    const ready = () => active && active === confirmed && !active.signal.aborted &&
        $('status').dataset.state === 'ready';
    const precise = () => $('precision').getAttribute('aria-pressed') === 'true';

    // Track contacts across canvas replacements. A second finger anywhere on
    // the page disarms this sequence until the last contact has gone away.
    window.addEventListener('pointerdown', e => {
        contacts.add(e.pointerId);
        if (contacts.size !== 1) interrupted = true;
    },true);
    for (const name of ['pointerup','pointercancel']) window.addEventListener(name, e => {
        contacts.delete(e.pointerId);
        if (!contacts.size) interrupted = false;
    },true);
    window.addEventListener('blur', () => { contacts.clear(); interrupted = false; });

    function action(button, fn) {
        const at = generation;
        button.onclick = () => {
            if (at !== generation || !button.isConnected || button.disabled || button.closest('[hidden]') ||
                document.hidden || interrupted) return;
            if (contacts.size) return disarm();
            fn();
        };
    }

    function status(state, message, refusal = false) {
        const node = $('status');
        node.dataset.state = state;
        node.toggleAttribute('data-refusal', refusal);
        node.textContent = message;
        const editing = state === 'ready' || state === 'checking';
        const canRetry = ['result','cutoff','failed'].includes(state);
        const canPlay = active.stream === 'play' && accepted;
        $('offers').hidden = $('tools').hidden = !editing;
        $('heading').textContent = editing ? 'Choose a tower' : 'Battle plan';
        $('start').hidden = $('undo').hidden = !editing;
        $('clear').hidden = !editing && !(canRetry && accepted?.placements.length);
        $('start').disabled = !ready();
        $('undo').disabled = !ready() || !accepted?.placements.length;
        $('clear').disabled = $('clear').hidden || (!canRetry && $('undo').disabled);
        $('reopen').disabled = $('reopen').hidden = !(canPlay && canRetry);
        $('retry').disabled = $('retry').hidden = !canRetry;
        $('retry').textContent = canPlay ? 'Play again' : 'Retry';
        for (const button of document.querySelectorAll('#tools button,#offers button,#orders button'))
            button.disabled = !ready();
        for (const button of $('orders').querySelectorAll('button')) button.hidden = !editing;
        if (ready()) {
            $('pan').hidden = zoom === 1;
            $('closer').disabled = zoom === 2.5;
            $('wider').disabled = zoom === 1;
            $('correction').hidden = !precise();
            $('place').disabled = !aim || short(selected) > 0n;
        }
        generation++;
        action($('undo'), () => edit(accepted.placements.slice(0,-1).map(token)));
        action($('clear'), () => ready() ? edit([]) : begin(false,true));
        action($('start'), () => begin(true));
        action($('reopen'), () => begin(false));
        action($('retry'), () => begin(active.stream === 'play'));
        if (ready()) bind();
    }

    function diagnostics(rows, replace = false) {
        const details = rows.flatMap(r => [
            ...(r.diagnostics || []),
            ...(r.omitted && r.omitted !== '0' ? [r.omitted + (r.omitted === '1' ? ' additional message' : ' additional messages')] : []),
            ...(r.cause ? [r.cause] : []),
        ]);
        if (!details.length && !replace) return;
        $('report').hidden = !details.length;
        $('report').querySelector('pre').textContent = details.join('\n');
    }

    function counters({reached,rounds,enemies,lives}) {
        $('time').textContent = reached.toFixed(2) + ' s';
        $('round').textContent = rounds;
        $('enemies').textContent = enemies;
        $('lives').textContent = lives;
    }

    function observe(current, raw) {
        current.signal.throwIfAborted();
        current.trace('rows', raw);
        const rows = JSON.parse(raw);
        const play = current.stream === 'play';
        if (play) diagnostics(rows);
        else current.rows.push(...rows);
        for (const row of rows) {
            switch (row.type) {
            case 'facts':
                current.facts = row;
                if (play) {
                    confirmPlanFacts(row,fixed,accepted.placements,offers);
                    current.notes = battleNotes(row);
                }
                break;
            case 'delivery':
                current.state = row.state;
                if (play) current.delivery = row;
                break;
            case 'picture':
                current.picture = row.number;
                if (play) current.actors = row.details;
                break;
            case 'offered':
                if (row.number === current.picture && play) {
                    current.picture = undefined;
                    counters(current.state);
                    const note = current.notes(current.delivery,current.actors);
                    for (const [id,text] of Object.entries(note)) {
                        if ($(id).textContent !== text) $(id).textContent = text;
                    }
                    $('battle').hidden = false;
                }
                break;
            case 'verified':
                if (play && row.number === 1) status('playing','Battle in progress');
                break;
            case 'finished': case 'cutoff': current.finish = row; break;
            }
        }
    }

    const nameFor = key => offers.get(key).detail.name;
    const short = offer => BigInt(offer.price) - BigInt(accepted.remaining);
    function hint() {
        const gesture = precise() ? 'Tap to aim, then choose Place.' : 'Tap an open cell or use arrows and Enter.';
        return nameFor(selected.key) + ' · ' + selected.price + '. ' + gesture;
    }
    function select(offer) {
        if (!ready()) return;
        disarm();
        if (short(offer) > 0n) {
            status('ready', nameFor(offer.key) + ' costs ' + offer.price +
                '. You need ' + short(offer) + ' more.', true);
            return;
        }
        selected = offer;
        for (const button of $('offers').children)
            button.setAttribute('aria-pressed',String(button.dataset.key === selected.key));
        status('ready',hint());
    }

    function describe() {
        document.title = fixed.name + ' · Towers';
        $('title').textContent = fixed.name;
        const seconds = (Number(plan.samples)-1)/60;
        $('goal').textContent = [plan.intent, fixed.lanes + (fixed.lanes === 1 ? ' lane' : ' lanes'),
            'Up to ' + seconds + ' s'].join('  ·  ');
        const locks = fixed.pieces.map((p,i) => (i+1) + '. ' + p.name + ' ' + p.cells.map(([x,y]) => '('+x+', '+y+')').join(' & '));
        const enemies = fixed.stationary.map(({wave},i) => 'E' + (i+1) + ' · Enemy ' + (i+1) +
            (active.state.fixed[i] !== null ? ' is present.' : ' appears in round ' + (wave+1) + '.'));
        $('guide').textContent = enemies.join(' ') + ' ' + (locks.length ? 'Locked (dashed) · ' + locks.join(', ') + '. ' : '') +
            (fixed.blocks.length || fixed.terrain.length ? '× marks obstacles. A number shows when a block clears. ' : '') +
            '➤ Entry · ◆ Exit. Numbers show your additions. Keep the lanes open.';
    }

    function showList() {
        const {placements,remaining,budget,key} = accepted;
        $('balance').textContent = remaining + ' / ' + budget + ' left';
        $('orders').replaceChildren(...placements.map((item,i) => {
            const {offer,detail} = offers.get(item.key);
            const li = node('li', (i+1) + '. ' + detail.name + ' ' + position(item) + ' · ' + offer.price);
            const button = node('button','Remove','remove');
            const locate = node('button','Find','locate');
            locate.setAttribute('aria-label','Locate addition ' + (i+1));
            button.setAttribute('aria-label','Remove addition ' + (i+1));
            li.append(button,locate);
            return li;
        }));
        $('command').textContent = ['node scripts/plan_mission.mjs',key,...placements.map(token)].join(' ');
        $('command').dataset.revision = revision;
        $('script').hidden = false;
        $('offers').replaceChildren(...Array.from(offers.values(), ({offer,detail}) => {
            const {name,range,footprint} = detail;
            const button = node('button');
            button.dataset.key = offer.key;
            button.setAttribute('aria-pressed',String(selected === offer));
            button.setAttribute('aria-disabled',String(short(offer) > 0n));
            const line = node('span',name,'line');
            line.append(node('span',offer.price + (short(offer)>0n ? ' · short '+short(offer) : ''),'price'));
            button.append(line,node('small',offer.role),node('small','Reach ' + range + ' · ' + footprint.join(' × ')));
            return button;
        }));
        confirmed.mark = draw($('overlay'),view,fixed,placements);
    }

    function encode(source, request) {
        const {display} = choices.find(choice => choice.key === request.key);
        return JSON.stringify({...request,offered:source.offers.map(o => o.offered),display});
    }

    function disarm() {
        confirmed?.cancel();
        confirmed?.mark();
        aim = undefined;
        $('aim').textContent = '';
        $('place').disabled = true;
    }

    function focusCell(point, box = measure(confirmed.canvas), anchored = true) {
        if (!ready() || !box) return;
        const [x,y] = point;
        const debt = short(selected);
        const {range,name} = offers.get(selected.key).detail;
        confirmed.mark(point,'aim',range/fixed.cell);
        cursor = point;
        aim = {point,box,anchored};
        $('aim').textContent = name + ' ' + position({x,y}) + ' · ' + selected.price +
            ' · ' + (debt > 0n ? debt + ' short' : -debt + ' left after');
        $('place').disabled = !precise() || debt > 0n;
        // A held confirmation of an older preview cannot buy the new one.
        const target = aim;
        action($('place'),() => { if (target === aim) confirmAim(); });
    }

    function confirmAim() {
        if (!ready() || !aim || interrupted || contacts.size || document.hidden) return;
        const {box,point:[x,y]} = aim;
        const canvas = confirmed.canvas;
        const [left,top,dx,dy] = view.layout(box.rect).cell(x,y);
        if (!same(box,measure(canvas)) ||
            !unobstructed(canvas,box,box.rect.left+left+dx/2,box.rect.top+top+dy/2)) {
            disarm();
            return status('ready','Bring the cell into view and aim again.',true);
        }
        if (short(selected)>0n) return select(selected);
        edit([...accepted.placements.map(token), selected.key + '@' + x + ',' + y], [x,y]);
    }

    function show(hit, release, hover = false) {
        // Travel from a picked cell to Place must not change the choice.
        if (!ready() || (hover && precise() && aim?.anchored)) return;
        if (!hit?.point) {
            aim = undefined;
            confirmed.mark();
            $('aim').textContent = '';
            $('place').disabled = true;
            if (release) status('ready','Choose a cell inside the grid.',true);
            return;
        }
        focusCell(hit.point,hit.box,!hover);
        if (release && !precise()) confirmAim();
    }

    function zoomTo(next) {
        const old = measure(confirmed.canvas);
        if (!old) return;
        const [cx,cy] = aim ? view.layout(old.rect).cell(...aim.point.map(v => v+.5)) :
            [old.clip.left+old.clip.width/2-old.rect.left,old.clip.top+old.clip.height/2-old.rect.top];
        disarm();
        zoom = next;
        $('board').style.width = zoom===1 ? '' : zoom*100+'%';
        const {rect,clip} = measure(confirmed.canvas);
        port.scrollTo(cx*rect.width/old.rect.width-clip.width/2,cy*rect.height/old.rect.height-clip.height/2);
        $('scale').textContent = Math.round(zoom*100)+'%';
        if (zoom>1) $('precision').setAttribute('aria-pressed','true');
        status('ready',hint());
    }

    function moveTo(point) {
        if (!ready() || interrupted || contacts.size || document.hidden) return;
        const owner = confirmed;
        const box = measure(owner.canvas);
        if (!box) return;
        const [left,top,dx,dy] = view.layout(box.rect).cell(...point);
        const {rect,clip} = box;
        if (rect.left+left >= clip.left && rect.left+left+dx <= clip.left+clip.width &&
            rect.top+top >= clip.top && rect.top+top+dy <= clip.top+clip.height) {
            return focusCell(point,box);
        }
        disarm();
        port.scrollTo(left+dx/2-clip.width/2,top+dy/2-clip.height/2);
        const next = measure(owner.canvas), at = generation;
        owner.pending().then(() => {
            if (ready() && confirmed===owner && generation===at && !aim &&
                same(next,measure(owner.canvas))) focusCell(point,next);
        },() => {});
    }

    const middle = () => fixed.grid.map(n => Math.floor(n/2));
    const step = change => moveTo((cursor ?? middle()).map((v,i) =>
        Math.max(0,Math.min(fixed.grid[i]-1,v+change[i]))));
    function bind() {
        for (const button of $('offers').children)
            action(button,() => select(offers.get(button.dataset.key).offer));
        for (const [i,li] of Array.from($('orders').children).entries()) {
            action(li.querySelector('.remove'),() => edit(accepted.placements.filter((_,n) => n !== i).map(token)));
            action(li.querySelector('.locate'),() => {
                const {x,y} = accepted.placements[i];
                confirmed.canvas.focus();
                moveTo([x,y]);
            });
        }
        action($('precision'),() => {
            disarm();
            $('precision').setAttribute('aria-pressed',String(!precise()));
            status('ready',hint());
        });
        action($('fit'),() => zoomTo(1));
        action($('closer'),() => zoomTo(Math.min(2.5,zoom+.5)));
        action($('wider'),() => zoomTo(Math.max(1,zoom-.5)));
        for (const b of $('tools').querySelectorAll('[data-step]')) {
            const [dx,dy] = b.dataset.step.split(',').map(Number);
            action(b,() => {
                if (b.closest('#correction')) step([dx,dy]);
                else {
                    disarm();
                    port.scrollBy(dx*port.clientWidth*.65,dy*port.clientHeight*.65);
                }
            });
        }
    }

    function keyboard(owner) {
        const {signal,canvas} = owner;
        canvas.tabIndex = 0;
        canvas.addEventListener('focus',() => {
            if (ready() && !contacts.size) moveTo(cursor ?? middle());
        },{signal});
        const arrows = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
        canvas.addEventListener('keydown', e => {
            if (!ready() || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
            if (Object.hasOwn(arrows,e.key)) {
                e.preventDefault();
                step(arrows[e.key]);
            } else if (e.key==='Enter' || e.key===' ') {
                e.preventDefault();
                if (!e.repeat) confirmAim();
            }
        },{signal});
    }

    function start(stream) {
        const canvas = node('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.setAttribute('aria-label', stream==='play' ? 'Battle in progress' :
            'Tower grid. Tap to place or use the arrow keys and Enter.');
        const current = active = attempt(++serial,stream,canvas);
        current.rows = [];
        return current;
    }

    async function issue(current, source, input) {
        const request = encode(source,input);
        current.signal.throwIfAborted();
        current.trace('request',request);
        const submit = current.stream === 'play' ? api.play_plan : api.prepare_plan;
        const owner = await submit(current.canvas,current.pending,raw => observe(current,raw),request);
        if (current.signal.aborted) return owner.free();
        current.display = owner;
    }

    function publish(current, source, input, message) {
        current.signal.throwIfAborted();
        preparation(current);
        const authored = fixed ?? current.facts;
        const projected = projection(authored);
        const terms = offers ?? indexOffers(source.offers,authored.offers);
        confirmPlanFacts(current.facts,authored,input.placements,terms);
        const overlay = node('div');
        overlay.id = 'overlay';
        overlay.setAttribute('aria-hidden','true');

        const previous = confirmed;
        const focus = previous && document.activeElement === previous.canvas;
        if (accepted && input !== accepted) revision++;
        fixed = authored;
        view = projected;
        offers = terms;
        plan = source;
        selected ??= source.offers[0];
        accepted = input;
        confirmed = current;
        $('board').replaceChildren(current.canvas,overlay);
        describe();
        counters(current.state);
        diagnostics(current.rows,true);
        showList();
        const readyHere = () => ready() && current===confirmed && !interrupted && !document.hidden;
        current.cancel = gestures(current.canvas,current.signal,readyHere,view.hit,show,() => {
            if (current !== confirmed) return;
            disarm();
            current.mark = draw(overlay,view,fixed,accepted.placements);
        });
        keyboard(current);
        status('ready',message ?? hint());
        previous?.retire();
        if (focus) current.canvas.focus({preventScroll:true});
    }

    function fail(current, error) {
        if (current.signal.aborted) return;
        current.trace('error',JSON.stringify(String(error)));
        current.retire();
        if (current.stream==='prepare') diagnostics(current.rows,true);
        if (confirmed) confirmed.canvas.tabIndex = -1;
        status('failed','Mission failed. ' + error +
            (confirmed ? ' Still showing the last verified order. Retry to restore it.' : ''));
    }

    async function edit(tokens, point) {
        if (!ready()) return;
        let input;
        try { input = plan.compose(tokens); }
        catch (error) { return status('ready',String(error),true); }
        disarm();
        const current = start('prepare');
        const label = point ? position({x:point[0],y:point[1]}) + ' · ' : '';
        status('checking',label + 'Checking placement…');
        try {
            await issue(current,plan,input);
            if (current.signal.aborted) return;
            publish(current,plan,input,point ? label + nameFor(selected.key) + ' added.' :
                'Plan updated. Full cost refunded.');
        } catch (error) {
            if (current.signal.aborted) return;
            const denied = current.rows.find(r => r.type==='setup' && r.placement);
            if (!denied) return fail(current,error);
            current.trace('error',JSON.stringify(String(error)));
            diagnostics(current.rows,true);
            current.retire();
            active = confirmed;
            confirmed.mark(point,'refused');
            status('ready',label + reason(denied.placement,fixed,error),true);
        }
    }

    async function begin(play, clear = false) {
        active?.retire();
        confirmed?.retire();
        confirmed = aim = cursor = undefined;
        zoom = 1;
        $('board').style.width = '';
        $('precision').setAttribute('aria-pressed','false');
        $('scale').textContent = '100%';
        $('aim').textContent = '';
        const current = start(play ? 'play' : 'prepare');
        const {signal,canvas} = current;
        $('board').replaceChildren(canvas);
        $('guide').textContent = '';
        $('battle').hidden = true;
        $('prior').textContent = prior ?? '';
        $('prior').hidden = !prior;
        diagnostics([],true);
        for (const id of ['time','round','enemies','lives']) $(id).textContent = '—';
        status(play ? 'starting' : 'loading',play ? 'Starting battle…' : 'Preparing the map…');
        try {
            if (selections.length !== 1 || !selections[0]) throw Error('Select exactly one mission.');
            const source = plan ?? await loadPlan(missions,selections[0],path => readBytes(path,signal));
            signal.throwIfAborted();
            if (!api) {
                const bindings = await import('./demos-pkg/towers_demos.js?v=d6b802d5e7ff10efc325764e6073469aca03a9882c6111f58d8c77ba0b2835d8');
                signal.throwIfAborted();
                await bindings.default({module_or_path:new URL('./demos-pkg/towers_demos_bg.wasm?v=d6b802d5e7ff10efc325764e6073469aca03a9882c6111f58d8c77ba0b2835d8', import.meta.url)});
                signal.throwIfAborted();
                api = bindings;
            }
            const input = accepted && !clear ? accepted : source.compose([]);
            await issue(current,source,input);
            if (signal.aborted) return;
            if (!play) return publish(current,source,input);
            const finish = current.finish;
            if (finish.type === 'cutoff') status('cutoff','Still undecided at the sample limit · ' + finish.reached + ' s');
            else status('result',finish.result + ' · ' + $('time').textContent);
            prior = 'Previous battle · '+$('status').textContent+' · Lives '+current.state.lives;
            canvas.setAttribute('aria-label',$('status').textContent);
        } catch (error) { fail(current,error); }
    }

    document.addEventListener('visibilitychange',() => {
        if (!document.hidden && ready()) {
            status('ready',$('status').textContent,$('status').hasAttribute('data-refusal'));
        } else if (document.hidden && $('status').dataset.state === 'checking') {
            active.retire();
            active = confirmed;
            status('ready','Edit cancelled. Your previous order is unchanged.');
        }
    });
    window.addEventListener('pagehide', () => {
        generation++;
        active?.retire();
        confirmed?.retire();
    });
    window.addEventListener('pageshow', e => { if (e.persisted) begin(false); });
    begin(false);
}
