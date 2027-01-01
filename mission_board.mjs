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
// Return a function that moves the aim without drawing the board again.
// The first `built` additions stand since an earlier round.
export function draw(overlay, view, facts, additions, built = 0, box = overlay.getBoundingClientRect()) {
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
    additions.forEach(({x,y},i) => mark([x,y],i < built ? 'addition built' : 'addition','').append(node('b',i+1)));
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
