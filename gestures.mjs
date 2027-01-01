// Mouse, wheel and finger input that moves a camera over a drawing. The visual
// demo and the missions both use this.

// CSS pixels a tap may wander. A fingertip rolls as it lifts.
const travel = {mouse:6, finger:10};
const quick = {time:350, distance:24};  // from one tap to the next
const closest = 16;         // two fingers nearer than this give no usable ratio
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const pixels = [1, 100/3, 100];         // per wheel pixel, line and page
// Wheel pixels for one whole step. A mouse sends 100 in one notch, and less on
// a scaled display (67 at 150 per cent). Track pads send many small amounts.
const notch = {wheel:50, pinch:14};
const distance = (a,b) => Math.hypot(a.x-b.x, a.y-b.y);
const centre = points => ({
    x:points.reduce((sum,p) => sum+p.x,0) / points.length,
    y:points.reduce((sum,p) => sum+p.y,0) / points.length,
});

// Listen on an element that shows a drawing. The browser sends it nothing where
// CSS clips it or covers it. options:
//   camera()    what the drawing shows now, never changed in place:
//     pose                    plain values that name the view, the scale first
//     pan(u,v)                the camera moved by fractions of the viewport
//     zoom(scale,u,v,u2,v2)   the camera at that scale, with the point of the
//                             drawing at (u,v) moved to (u2,v2), else held there
//   move(camera)  show it
//   viewport()  the drawing's client rectangle
//   point(event)  where the pointer is, as {x,y} in the frame of that rectangle
//   enabled()   false ends a gesture and ignores input
//   press(event)       one pointer went down. Exactly one of these follows:
//   tap(event, count, held)  it came up in place. The event is the press. count
//                        is 2 for a quick second tap. held is the time between,
//                        in milliseconds
//   cancel()             it cannot become a tap any more
//   hover(event)       a mouse moved with no button down
//   grab(event)        one pointer went down. Return {move,drop} to move something
//                      on the drawing instead of the drawing:
//     move(dx,dy)      how far it went since it stopped being a tap
//     drop(kept)       it ended. false when another finger or the page broke it off
export function gestures(element, options, signal) {
    const {press:pressed = () => {}, tap = () => {}, cancel = () => {}, hover = () => {},
        grab = () => undefined, enabled = () => true, point = ({clientX:x,clientY:y}) => ({x,y})} = options;
    const contacts = new Set();     // every pointer down on the element
    const fingers = new Map();      // the one or two that steer, by pointer id
    let press, hold, tapped, load;

    // Steer from the camera and places at the last change of fingers, never
    // from the previous event, so rounding and map edges leave no drift.
    function grip() {
        const camera = options.camera(), {left,top,width,height} = options.viewport();
        const points = Array.from(fingers.values(), p => ({...p}));
        hold = {camera, latest:camera.pose, box:{left,top,width,height}, points, middle:centre(points)};
    }
    function letGo() {
        tapped = undefined;
        if (!press) return;
        press = undefined;
        cancel();
    }
    function unload(kept) {
        const last = load;
        load = undefined;
        if (last?.from) last.drop(kept);
    }
    function stop() {
        fingers.clear();
        letGo();
        unload(false);
    }
    function steer() {
        const {camera, box, points, middle} = hold;
        const now = [...fingers.values()], to = centre(now);
        let next;
        if (now.length === 1) next = camera.pan((middle.x-to.x)/box.width,(middle.y-to.y)/box.height);
        else {
            const spread = both => Math.max(closest,distance(...both));
            // This order gives exactly the same scale while the spread is the same.
            next = camera.zoom(camera.pose[0]*(spread(now)/spread(points)),
                (middle.x-box.left)/box.width, (middle.y-box.top)/box.height,
                (to.x-box.left)/box.width, (to.y-box.top)/box.height);
        }
        if (same(next.pose,hold.latest)) return;
        hold.latest = next.pose;
        options.move(next);
    }
    function follow(e) {
        const finger = fingers.get(e.pointerId), {left,top,width,height} = options.viewport();
        if (!enabled() || !element.hasPointerCapture(e.pointerId) ||
            width !== hold.box.width || height !== hold.box.height) return stop();
        // The page scrolled, or something else moved the camera. Another cell
        // may now lie under the finger. Carry on from what is there.
        if (left !== hold.box.left || top !== hold.box.top || !same(options.camera().pose,hold.latest)) {
            letGo();
            unload(false);
            grip();
        }
        Object.assign(finger,point(e));
        if (press && distance(press,finger) > travel[e.pointerType==='mouse' ? 'mouse' : 'finger']) {
            letGo();
            if (load) load.from = {...finger};
        }
        if (press) return;
        if (load) load.move(finger.x-load.from.x,finger.y-load.from.y);
        else steer();
    }

    // Two fingers make no tap, also when one stands on a control beside the drawing.
    window.addEventListener('pointerdown',() => {
        if (!press) return;
        letGo();
        unload(false);
    },{capture:true,signal});
    element.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        // The last release of this mouse went missing.
        if (fingers.has(e.pointerId)) stop();
        contacts.add(e.pointerId);
        if (!enabled() || fingers.size === 2) return;
        element.setPointerCapture(e.pointerId);
        fingers.set(e.pointerId,point(e));
        const alone = contacts.size === 1 && e.isPrimary;
        if (!alone) {
            letGo();
            unload(false);
        }
        grip();
        if (alone) {
            press = {...point(e),event:e};
            load = grab(e);
            pressed(e);
        }
    },{signal});
    element.addEventListener('pointermove', e => {
        const mouse = e.pointerType === 'mouse';
        if (mouse && !(e.buttons & 1)) {
            // The release went somewhere else, such as a system menu.
            contacts.delete(e.pointerId);
            if (fingers.has(e.pointerId)) stop();
        }
        if (fingers.has(e.pointerId)) follow(e);
        else if (mouse && !e.buttons && enabled()) hover(e);
    },{signal});
    element.addEventListener('pointerup', e => {
        contacts.delete(e.pointerId);
        if (!fingers.has(e.pointerId)) return;
        follow(e);
        if (!fingers.delete(e.pointerId)) return;
        if (!press) {
            unload(true);
            return grip();
        }
        load = undefined;
        const spot = {time:e.timeStamp,x:press.x,y:press.y}, {event} = press;
        press = undefined;
        const second = tapped && spot.time-tapped.time <= quick.time && distance(spot,tapped) <= quick.distance;
        tapped = second ? undefined : spot;
        // End typing, as the click would that touchend refuses below. Focus on
        // the drawing itself would show the keyboard's ring around it.
        const focus = document.activeElement;
        if (e.pointerType !== 'mouse' && focus !== element) focus?.blur();
        tap(event,second ? 2 : 1,e.timeStamp-event.timeStamp);
    },{signal});
    for (const name of ['pointercancel','lostpointercapture']) element.addEventListener(name, e => {
        contacts.delete(e.pointerId);
        if (fingers.has(e.pointerId)) stop();
    },{signal});
    window.addEventListener('resize',stop,{signal});
    // A mouse pressed while input is off is not held, so it can come up anywhere.
    window.addEventListener('pointerup',e => contacts.delete(e.pointerId),{signal});
    // The releases of these fingers may never reach the page.
    const leave = () => { contacts.clear(); stop(); };
    window.addEventListener('blur',leave,{signal});
    document.addEventListener('visibilitychange',() => { if (document.hidden) leave(); },{signal});

    // Zoom about the pointer. Say whether the camera moved.
    function zoom(e, scale) {
        const {left,top,width,height} = options.viewport();
        if (!(width > 0 && height > 0)) return false;
        const camera = options.camera();
        const {x,y} = point(e), next = camera.zoom(scale,(x-left)/width,(y-top)/height);
        if (same(next.pose,camera.pose)) return false;
        options.move(next);
        return true;
    }
    element.addEventListener('wheel', e => {
        // A track pad pinch arrives as ctrl+wheel. Never let it zoom the page.
        if (e.ctrlKey) e.preventDefault();
        // The page has kept this turn of the wheel and scrolls to its end.
        if (!enabled() || !e.cancelable) return;
        // Firefox counts in lines only for a page that asks for the mode first.
        const size = Math.abs(pixels[e.deltaMode] * e.deltaY);
        if (!size) return;
        const step = Math.min(1,size/(e.ctrlKey ? notch.pinch : notch.wheel)) * -Math.sign(e.deltaY);
        // A wheel that can move nothing here scrolls the page.
        if (zoom(e,options.camera().pose[0] * 1.15**step)) e.preventDefault();
    },{passive:false,signal});
    // Safari on a Mac has its own events for that pinch. An iPhone sends them
    // too, beside the fingers that already steer.
    let pinched = 1;
    for (const name of ['gesturestart','gesturechange']) element.addEventListener(name, e => {
        const ratio = name === 'gesturestart' ? 1 : e.scale/pinched;
        pinched = e.scale;
        if (!enabled() || contacts.size) return;
        e.preventDefault();
        zoom(e,options.camera().pose[0]*ratio);
    },{passive:false,signal});

    // A tap can uncover a button that floats over the drawing. The browser's
    // click after the tap would press it.
    element.addEventListener('touchend', e => { if (e.cancelable) e.preventDefault(); },{passive:false,signal});

    // A finger that can move nothing here scrolls the page, as the wheel does.
    // The browser then cancels its pointer. Refuse that for any other gesture.
    function scrolls(touches) {
        if (!enabled()) return true;
        if (load) return false;
        const page = document.scrollingElement, camera = options.camera();
        return touches.length === 1 && [1,-1].every(way => same(camera.pan(way,way).pose,camera.pose)) &&
            page.scrollHeight > page.clientHeight && getComputedStyle(page).overflowY !== 'hidden';
    }
    element.addEventListener('touchstart', e => { if (e.cancelable && !scrolls(e.touches)) e.preventDefault(); },{passive:false,signal});
    element.style.touchAction = 'pan-y';
    signal?.addEventListener('abort',() => {
        leave();
        element.style.touchAction = '';
    },{once:true});
}
