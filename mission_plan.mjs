// Planning metadata is an author declaration, not a second reader for the catalogue.
// Both hosts publish the returned ordered texts through the ordinary mission runner.
const U32 = '4294967295';
const U64 = '18446744073709551615';
const I64 = '9223372036854775807';
const marker = '@towers-plan';
const prefix = '// ' + marker + ' ';
const utf8 = new TextEncoder();

function requireValue(ok, message) {
    if (!ok) throw new Error(message);
}

function identifier(value) {
    return typeof value === 'string' && /^[a-z0-9_]+$/.test(value) && /[a-z_]/.test(value);
}

function address(value, mod, kind) {
    const start = mod + ':' + kind + ':';
    return typeof value === 'string' && value.startsWith(start) && identifier(value.slice(start.length));
}

function number(text, max, label, positive = false) {
    requireValue(typeof text === 'string' && text.length <= max.length
        && (text.length < max.length || text <= max) && /^(0|[1-9][0-9]*)$/.test(text)
        && !(positive && text === '0'), 'Invalid ' + label);
    return text;
}

function selection(missions, chosen) {
    requireValue(Array.isArray(missions), 'Invalid mission list');
    const seen = new Set();
    let result;
    for (const row of missions) {
        requireValue(Array.isArray(row) && row.length === 4, 'Invalid mission row');
        const [key,mod,mission,paths] = row;
        requireValue(identifier(key) && identifier(mod) && address(mission,mod,'mission')
            && !seen.has(key), 'Invalid or duplicate mission selection');
        seen.add(key);
        requireValue(Array.isArray(paths) && paths.length, 'Missing mission files');
        const names = new Set();
        for (const path of paths) {
            requireValue(typeof path === 'string' && /^assets\/missions\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.ron$/.test(path)
                && !names.has(path.toLowerCase()), 'Unsafe or duplicate mission path');
            names.add(path.toLowerCase());
        }
        if (key === chosen) result = {mod,mission,paths:[...paths]};
    }
    requireValue(result, 'Unknown mission selection');
    return result;
}

function readText(path, bytes) {
    requireValue(bytes instanceof Uint8Array, 'Expected bytes for ' + path);
    // Keep an initial U+FEFF visible to reject it, rather than silently stripping it.
    const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const exact = utf8.encode(text);
    requireValue(!text.startsWith('\ufeff') && bytes.length === exact.length
        && exact.every((v,i) => v === bytes[i]), 'Expected UTF-8 without BOM in ' + path);
    return text;
}

function prose(text) {
    return typeof text === 'string' && !/[\p{Cc}\p{Cs}]/u.test(text);
}

// Validate the installed menu as a whole before either host can select a row.
// Multiple missions may reference an identical file owned by the same mod.
export function defineMissions(entries) {
    requireValue(Array.isArray(entries) && entries.length, 'Missing missions');
    const ids = new Set(), files = new Map(), choices = [], missions = [];
    for (const entry of entries) {
        requireValue(entry && typeof entry === 'object' && !Array.isArray(entry)
            && Object.keys(entry).length === 6, 'Invalid mission choice');
        const {key,title,display,mod,mission} = entry;
        requireValue(prose(title) && title.trim() && ['top-down','pitched'].includes(display),
            'Invalid mission title or display');
        requireValue(!ids.has(mission), 'Duplicate mission ID');
        ids.add(mission);
        requireValue(Array.isArray(entry.paths), 'Missing mission files');
        const paths = Object.freeze([...entry.paths]);
        choices.push(Object.freeze({key,title,display,mod,mission,paths}));
        missions.push(Object.freeze([key,mod,mission,paths]));
    }
    selection(missions,choices[0].key);
    for (const {mod,paths} of choices) {
        for (const path of paths) {
            const name = path.toLowerCase(), owner = files.get(name);
            requireValue(!owner || (owner.path === path && owner.mod === mod), 'Conflicting mission path');
            files.set(name,{path,mod});
        }
    }
    return Object.freeze({choices:Object.freeze(choices), missions:Object.freeze(missions)});
}

export function planLink({key,title}) {
    const link = document.createElement('a');
    link.href = './mission.html?plan=' + key;
    link.textContent = title;
    return link;
}

function declaration(text, mission, mod) {
    const end = text.indexOf('\n');
    const line = end < 0 ? text : text.slice(0,end).replace(/\r$/, '');
    requireValue(line.startsWith(prefix + '[') && line.endsWith(']') && !line.includes('\r')
        && text.indexOf(marker, prefix.length) < 0 && utf8.encode(line).length <= 16384,
        'Expected one // @towers-plan array on the first line (16 KiB maximum)');
    const data = JSON.parse(line.slice(prefix.length));
    const [id,seed,samples,budget,intent,rows] = data;
    requireValue(data.length === 6 && id === mission && prose(intent) && Array.isArray(rows)
        && rows.length, 'Invalid declaration for ' + mission);
    number(seed,U64,'seed');
    number(samples,U32,'sample count',true);
    number(budget,I64,'budget');
    const byKey = new Map();
    const ids = new Set();
    for (const row of rows) {
        requireValue(Array.isArray(row) && row.length === 6, 'Invalid tower offer');
        const [key,kind,base,offered,price,role] = row;
        requireValue(identifier(key) && !byKey.has(key) && (kind === 'Zapper' || kind === 'Pulser')
            && prose(role), 'Invalid or duplicate tower offer');
        for (const name of [base,offered]) {
            requireValue(address(name,mod,'tower') && !ids.has(name), 'Invalid or repeated tower ID');
            ids.add(name);
        }
        number(price,I64,'price',true);
        byKey.set(key, Object.freeze({key,kind,base,offered,price,role}));
    }
    return {seed,samples,budget,intent,byKey};
}

export async function loadPlan(missions, key, readBytes) {
    const {mod,mission,paths} = selection(missions,key);
    const original = [];
    for (const path of paths) {
        const text = readText(path,await readBytes(path));
        requireValue(path === paths.at(-1) || !text.includes(marker), 'Unexpected plan marker in ' + path);
        original.push(Object.freeze({mod,path,text}));
    }
    const {seed,samples,budget,intent,byKey} = declaration(original.at(-1).text,mission,mod);
    const offers = Object.freeze([...byKey.values()]);
    const classes = offers.map(o => o.kind + '(id:"' + o.offered + '",extends:"' + o.base + '",cost:' + o.price + ')');
    original.push(Object.freeze({mod,path:'plan/offers.ron',text:'[' + classes.join(',') + ']\n'}));

    function compose(tokens) {
        requireValue(Array.isArray(tokens), 'Expected an ordered list of placements');
        let balance = BigInt(budget);
        const placements = [], additions = [];
        for (const token of tokens) {
            const parts = typeof token === 'string' && /^([a-z0-9_]+)@([0-9]+),([0-9]+)$/.exec(token);
            requireValue(parts, 'Expected OFFER@X,Y');
            const offer = byKey.get(parts[1]);
            requireValue(offer, 'Unknown tower offer');
            const x = Number(number(parts[2],U32,'column'));
            const y = Number(number(parts[3],U32,'row'));
            const cost = BigInt(offer.price);
            requireValue(cost <= balance, offer.price + ' needed, ' + balance + ' left');
            balance -= cost;
            placements.push(Object.freeze({key:offer.key,x,y}));
            additions.push('PlacedTower(tower:"' + offer.offered + '",grid_pos:(' + x + ',' + y + '))');
        }
        const sources = [...original];
        if (additions.length) {
            const text = '[Patch(target:"' + mission + '",fields:{"initial_entities.towers":Append(['
                + additions.join(',') + '])})]\n';
            sources.push(Object.freeze({mod,path:'plan/layout.ron',text}));
        }
        return Object.freeze({key,mission,seed,samples,budget,remaining:String(balance),
            placements:Object.freeze(placements),sources:Object.freeze(sources)});
    }
    return Object.freeze({intent,offers,samples,budget,compose});
}
