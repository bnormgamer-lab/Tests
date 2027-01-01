// What the page draws over the battlefield and says about a battle. Nothing
// here talks to the player, the network or the camera controls.
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);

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

export function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    return el;
}
export function token({key,x,y}) { return key + '@' + x + ',' + y; }
export function position({x,y}) { return '(' + x + ', ' + y + ')'; }

// Why a tower of one cell cannot stand, for each cell where that is known. The
// reasons have the player's form and order. `lanes` holds the rows of this round
// in web/mission_ground.mjs. Without them only the player knows the roads' cells.
export function survey({terrain,blocks,pieces}, lanes) {
    const faults = new Map();
    const add = (cell,fault) => { if (!faults.has(String(cell))) faults.set(String(cell),Object.freeze(fault)); };
    for (const cell of terrain) add(cell,{problem:'Terrain'});
    blocks.forEach(({cells},block) => { for (const cell of cells) add(cell,{problem:'Block',block}); });
    pieces.forEach(({cells,footprint:[w,h]},owner) => cells.forEach(([x,y],i) => {
        for (let n = 0; n < w*h; n++) add([x+n%w,y+Math.floor(n/w)],{problem:'Overlap',owner,owner_pylon:cells.length>1 ? i : null});
    }));
    lanes?.forEach((row,y) => [...row].forEach((lane,x) => {
        if (lane !== '.') add([x,y],{problem:'Route',lane:parseInt(lane,36)-1});
    }));
    return faults;
}

const svg = (tag, attributes, ...parts) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [name,value] of Object.entries(attributes)) el.setAttribute(name,value);
    el.append(...parts);
    return el;
};
// Draw the board. The first `built` additions stand since an earlier round, and
// `fresh` is the price of the last one while it is new. `faults` comes from
// survey, and `known` says that it holds the roads' cells too. Return a function
// that shows marks without drawing the board again. Each mark has:
//   cell, kind   the cell and its style
//   reach        the radius of the tower's circle, in cells
//   note, gap    words beside the cell, and their distance from it
//   again        true repeats the movement that answers a press
export function draw(overlay, view, facts, additions, {built = 0, fresh, faults = new Map(), known = false,
    box = overlay.getBoundingClientRect(), avoid = () => []} = {}) {
    const [cols,rows] = facts.grid;
    const part = document.createDocumentFragment();
    const layout = view.layout(box);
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
    const [,,dx,dy] = layout.cell(0,0), routes = facts.paths.map(route => route.map(layout.foot));
    // A square on each free cell. Without the roads' cells, leave out those under the drawn lines.
    const board = mark([0,0],'board','',[cols,rows]), taken = new Set(additions.map(({x,y}) => String([x,y])));
    if (!known) for (const points of routes) points.slice(1).forEach(([x,y],i) => {
        const [u,v] = points[i], steps = Math.ceil(4*Math.hypot((x-u)/dx,(y-v)/dy));
        for (let n = 0; n <= steps; n++) taken.add(String(layout.hit(0,0,u+(x-u)*n/steps,v+(y-v)*n/steps)));
    });
    if (dx >= 5 && dy >= 5) {
        const inset = Math.min(3,dx*.1), [w,h] = [dx,dy].map(side => Number((side-2*inset).toFixed(2)));
        let squares = '';
        for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
            const cell = String([x,y]);
            if (!faults.has(cell) && !taken.has(cell))
                squares += `M${(x*dx+inset).toFixed(2)} ${(y*dy+inset).toFixed(2)}h${w}v${h}h${-w}z`;
        }
        board.append(svg('svg',{},svg('path',{d:squares})));
    }
    // Keep the actual course visible under a fine direction guide.
    for (const points of routes) {
        part.append(svg('svg',{},svg('polyline',{points:points.join(' '),class:'course'})));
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
    for (const {cells,clears} of facts.blocks) if (clears != null) for (const cell of cells) mark(cell,'block','×' + (clears+1));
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
    additions.forEach(({x,y},i) => {
        const added = mark([x,y],i < built ? 'addition built' : 'addition','');
        added.append(node('b',i+1));
        if (fresh === undefined || i !== additions.length-1) return;
        added.classList.add('fresh');
        added.append(node('i','−' + fresh));
    });
    const hints = node('div',undefined,'hints');
    part.append(hints);
    overlay.replaceChildren(part);

    // Put the words above the cell, or where nothing covers them.
    function write({cell:[x,y],kind,note:words,gap = 8,again}) {
        const [left,top] = layout.cell(x,y), note = node('div',words,again ? 'note again' : 'note');
        note.dataset.kind = kind;
        hints.append(note);
        const w = note.offsetWidth, h = note.offsetHeight, covers = avoid();
        const middle = left+dx/2-w/2, centre = top+dy/2-h/2;
        const spots = [[middle,top-gap-h],[middle,top+dy+gap],[left-gap-w,centre],[left+dx+gap,centre]].map(([u,v]) => {
            const a = Math.max(6,Math.min(box.width-w-6,u)), b = Math.max(6,Math.min(box.height-h-6,v));
            const on = (l,t,r,d) => Math.max(0,Math.min(a+w,r)-Math.max(a,l)) * Math.max(0,Math.min(b+h,d)-Math.max(b,t));
            return {a,b,hidden:covers.reduce((sum,c) => sum + on(c.left,c.top,c.left+c.width,c.top+c.height),on(left,top,left+dx,top+dy))};
        });
        const {a,b} = spots.reduce((best,spot) => spot.hidden < best.hidden-1 ? spot : best);
        note.style.left = a + 'px';
        note.style.top = b + 'px';
    }
    return marks => {
        hints.replaceChildren();
        for (const {cell:[x,y],kind,reach,again} of marks) {
            if (reach > 0) mark([x+.5-reach,y+.5-reach],'reach','',[reach*2,reach*2]).dataset.kind = kind;
            mark([x,y],kind + (again ? ' again' : ''),'');
        }
        hints.append(part);
        for (const wanted of marks) if (wanted.note) write(wanted);
    };
}

// The full reason for the line of text, and the short one for the note at the cell.
export function reason(p, facts, error) {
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
export function brief({problem,owner}, facts) {
    return {Route:'Enemies walk here',Terrain:'Nothing can stand here',Block:'Something is in the way',
        Overlap:(facts.pieces[owner]?.name ?? 'A tower') + ' stands here'}[problem] ?? 'No room here';
}

// Keep a bounded selection even when a pulse reaches a crowd. Event rows
// retain the tail in occurrence order. Actor and target rows start at the head.
function selection(limit, recent=false) {
    const rows=[];
    let count=0;
    return {
        add(text) {
            count++;
            if (rows.length===limit) {
                if (!recent) return;
                rows.shift();
            }
            rows.push(text);
        },
        text(separator='  ·  ', suffix=false) {
            const text=rows.join(separator);
            if (count<=limit) return text;
            const shown=limit+' of '+count;
            return suffix ? text+' ('+shown+' shown)' : (recent?'Last ':'')+shown+' · '+text;
        },
    };
}

const amount = value => value!==0 && Math.abs(value)<0.01 ?
    Number(value.toPrecision(2)) : Number(value.toFixed(2));

function receipt({axis,impact,kind}) {
    const inverse=impact?.inverse;
    const name={
        Damage:inverse?'healing':'damage', Speed:inverse?'haste':'slow',
        Poison:inverse?'regeneration':'poison', Age:inverse?'inverse age':'age',
    }[axis];
    if (!impact) return name+(kind==='EffectExpired'?' ended':' applied');
    const type={Instantaneous:'instant ',Permanent:'permanent ',Expiring:'timed ',Illusory:'illusory '};
    const prefix=type[impact.kind] ?? '';
    if (kind==='EffectExpired') return prefix+name+' ended';
    const unit={Distance:' path units',Time:' s'}[impact.basis];
    const duration=unit && impact.duration!=null ? ' for '+amount(impact.duration)+unit : '';
    // A receipt is not an observed HP delta or a promise that a slot won.
    return prefix+(axis==='Damage' ? amount(impact.magnitude)+' '+name+' (nominal)' : name)+duration;
}

// A separate account per paid order. Keep a fizzle visible when a later
// escape concerns another enemy. Towers keep their issued IDs throughout.
export function battleNotes(facts) {
    const towers=new Map();
    const history=selection(7,true);
    let previous, notes, lives, interruption='', exit='', action='', effect='', moment='';
    return (delivery, actors) => {
        // A camera repaint can offer another picture of the current delivery.
        if (delivery===previous) return notes;
        const {state,events}=delivery;
        if (lives===undefined) {
            lives=state.lives;
            for (const [i,id] of state.towers.entries()) {
                const {name,cells}=facts.pieces[i];
                towers.set(id,name+' ('+cells[0].join(',')+')');
            }
        }
        const actions=selection(5,true), effects=selection(3,true);
        const misses=selection(2,true), escapes=selection(3,true);
        function record(group, line, highlight=false) {
            if (group===escapes || group===misses) moment='';
            else if (highlight) moment=line;
            group.add(line);
            history.add(line);
        }
        for (const e of events) {
            const time=e.time.toFixed(2)+' s · ';
            switch (e.kind) {
            case 'TowerFizzle':
                record(misses,time+towers.get(e.tower)+' lost its target.');
                break;
            case 'GateCrossing':
                record(actions,time+'#'+e.entity+' crossed '+towers.get(e.gate),true);
                break;
            case 'TowerFire': {
                const targets=selection(4);
                for (const id of e.target_ids) targets.add('#'+id);
                record(actions,time+towers.get(e.tower)+(e.target_ids.length ?
                    ' fired at '+targets.text(', ',true) : ' fired with no targets'),true);
                break;
            }
            case 'EffectApplied': case 'EffectExpired': {
                const group=e.axis==='Damage' && e.kind==='EffectApplied' ? actions : effects;
                record(group,time+'#'+e.entity+' · '+receipt(e));
                break;
            }
            case 'PositionSnap': {
                const delta=e.new_progress-e.old_progress;
                const direction=delta>0 ? 'forward ' : delta<0 ? 'back ' : '';
                record(effects,time+'#'+e.entity+' snapped '+direction+amount(Math.abs(delta)),true);
                break;
            }
            case 'Death': record(actions,time+'#'+e.entity+' died',true); break;
            case 'EnemyEscape': record(escapes,time+'#'+e.entity+' escaped'); break;
            }
        }
        action=actions.text() || action;
        effect=effects.text() || effect;
        interruption=misses.text() || interruption;
        const change=Math.abs(lives-state.lives);
        const balance=change ? 'Update total · '+change+(change===1?' life':' lives')+
            (state.lives<lives?' lost':' gained') : '';
        exit=[escapes.text(),balance].filter(Boolean).join(' · ') || exit;
        lives=state.lives;

        const hp=selection(4), charge=selection(4);
        for (const a of actors) {
            if (!towers.has(a.id)) hp.add('#'+a.id+' · '+amount(a.hp)+'/'+amount(a.max_hp)+' HP');
            else if (a.charge_progress>0)
                charge.add(towers.get(a.id)+' '+Math.floor(100*a.charge_progress)+'%');
        }
        const charging=charge.text();
        notes={health:hp.text('   '),charging:charging && 'Charging · '+charging,
            action,effect,interruption,exit,moment,recent:history.text('\n')};
        previous=delivery;
        return notes;
    };
}
