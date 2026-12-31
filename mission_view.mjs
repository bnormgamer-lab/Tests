// What a person sees of the map: the camera, the cells under a pointer and the
// battle's clock. Nothing here touches the page.

// The whole map drawing, as the player draws it at scale 1.
const width = 960, height = 768;
const drawing = width / height;

export const maxScale = 8;
// Zooming in and out again leaves a last digit over.
const bounded = n => n < 1+1e-9 ? 1 : Math.min(maxScale,n);
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);

// Scale 1 shows the entire map, as large as the viewport allows. x and y are
// the map point at the centre of the viewport, as fractions of the map with y
// down. The player in Rust applies the same limits to the same pose.
export function inspection(scale = 1, x = .5, y = .5, aspect = drawing) {
    if (![scale,x,y,aspect].every(Number.isFinite) || aspect <= 0) throw Error('Invalid camera coordinates.');
    scale = bounded(scale);
    // Viewport size on each axis, in fitted maps. One of them is always 1.
    const wide = aspect / drawing, least = Math.min(wide,1);
    const rx = wide/least, ry = 1/least;
    function limit(value, ratio) {
        const half = .5*ratio / scale;
        return half >= .5 ? .5 : Math.min(1-half, Math.max(half,value));
    }
    x = limit(x,rx);
    y = limit(y,ry);
    return Object.freeze({
        pose:Object.freeze([scale,x,y]),
        aspect,
        // At this scale the map reaches every edge of the viewport.
        cover:Math.max(rx,ry),
        // Where the whole map lies, for the viewport's client rectangle.
        rectangle({left,top,width,height}) {
            return {left:left+(.5*rx/scale-x)*scale*width/rx, top:top+(.5*ry/scale-y)*scale*height/ry,
                width:width*scale/rx, height:height*scale/ry};
        },
        // u and v are fractions of the viewport. The map point there stays
        // put, or arrives at (toU,toV) when a pinch also travels.
        zoom(next, u = .5, v = .5, toU = u, toV = v) {
            next = bounded(next);
            const shift = 1/scale - 1/next;
            return inspection(next, x+(u-.5)*shift*rx-(toU-u)*rx/next, y+(v-.5)*shift*ry-(toV-v)*ry/next, aspect);
        },
        pan(dx,dy) { return inspection(scale,x+dx/scale*rx,y+dy/scale*ry,aspect); },
        reshape(aspect) { return inspection(scale,x,y,aspect); },
    });
}

// Use the issued camera on each axis. Test the original pointer against
// projected client edges, without a second conversion of that pointer.
// Every rectangle passed in is the viewport's, not the map's.
export function projection({ grid:[cols,rows], cell, center:[cx,cy], zoom,
    display='top-down', origin, pitch:spacing, extent }, camera = inspection()) {
    const pitched = display === 'pitched';
    if ((!pitched && display !== 'top-down') ||
        (pitched && (!same(extent,[width,height]) || ![origin,spacing].every(pair =>
            Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite)))))
        throw Error('Missing or unsupported mission geometry.');
    const worldHeight = height / zoom, worldWidth = worldHeight * width / height;
    function axis(count, center, span, size, d, offset) {
        // Keep the original rounding order on top-down shared boundaries.
        // The pitched transform supplies the two exact backing-plane steps.
        const scale = size / span;
        const pitch = pitched ? spacing[d]*size/extent[d] : cell * scale;
        const base = pitched ? i => (origin[d] + i*spacing[d])*size/extent[d]
            : i => size/2 + (i*cell - center)*scale;
        const edge = offset ? i => offset + base(i) : base;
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

    function layout({width:vw,height:vh}, position = camera) {
        const {width:w,height:h,left:dx,top:dy} = position.rectangle({width:vw,height:vh,left:0,top:0});
        if (![w,h].every(v => Number.isFinite(v) && v > 0)) return null;
        const x = axis(cols,cx,worldWidth,w,0,dx), y = axis(rows,cy,worldHeight,h,1,dy);
        if (!x || !y) return null;
        return {
            cell(i,j) { return [x.edge(i),y.edge(j),x.pitch,y.pitch]; },
            foot([u,v]) { return [dx+(width/2+(u-cx)*zoom)*w/width,dy+(height/2+(v-cy)*zoom)*h/height]; },
            hit(left,top,u,v) {
                if (!(left+x.edge(0) < left+x.edge(1) && left+x.edge(cols-1) < left+x.edge(cols) &&
                      top+y.edge(0) < top+y.edge(1) && top+y.edge(rows-1) < top+y.edge(rows))) return null;
                const i = x.index(left,u), j = y.index(top,v);
                return i === undefined || j === undefined ? null : [i,j];
            },
        };
    }
    const backing = layout({width,height},inspection());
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

// Keep slow frames on the animation clock. Only a hidden tab pauses play.
export function visibleClock(page, signal, now = () => performance.now()) {
    let hiddenAt = page.hidden ? now() : null;
    let paused = 0, last = 0;
    page.addEventListener('visibilitychange', () => {
        if (page.hidden) hiddenAt ??= now();
        else if (hiddenAt !== null) {
            paused += now() - hiddenAt;
            hiddenAt = null;
        }
    }, {signal});
    return timestamp => last = Math.max(last, timestamp - paused);
}

export const rates = Object.freeze([.25,.5,1,2,4]);

// Milliseconds of battle. Each tick adds the visible time since the one
// before. The first tick after play or seek adds nothing, so a wait before it
// skips no battle. A later slow frame does count.
export function battleClock() {
    let time = 0, playing = false, rate = 1, end, last;
    function moment(ms) {
        if (!Number.isFinite(ms)) throw Error('Invalid battle time.');
        return Math.max(0,ms);
    }
    return Object.freeze({
        get time() { return time; },
        get playing() { return playing; },
        get rate() { return rate; },
        // The battle's last moment, or undefined while nobody knows it.
        get end() { return end; },
        set end(ms) { end = ms === undefined ? undefined : moment(ms); },
        // now comes from visibleClock.
        tick(now) {
            if (playing) {
                time += rate * (now - (last ?? now));
                last = now;
            }
            if (time >= end) {
                time = end;
                playing = false;
            }
            return time;
        },
        play() {
            if (playing) return;
            playing = true;
            last = undefined;
        },
        pause() { playing = false; },
        seek(ms) {
            time = Math.min(moment(ms), end ?? Infinity);
            last = undefined;
        },
        setRate(next) {
            if (!rates.includes(next)) throw Error('Unknown battle speed.');
            rate = next;
        },
    });
}
