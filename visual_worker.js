// The UI owns the warm interpreter. This module also runs in a dedicated
// worker which owns the accelerated device for its entire lifetime. No WebGPU
// pipeline or Wasm pointer crosses heaps. Only accepted inputs and receipts do.
const AUTO_SLOTS = 10;
const AUTO_SOURCE_KIB = 1024;

export function createLiveRenderer({base, open, reveal, notify, bindings, binary, software = false}) {
    let worker, request, generation = 0, phase = 'idle', sourceId;
    let status, rank, playing = false, sent = 0, received = 0;
    let lastProgress = 0;

    function cancel() {
        ++generation;
        // A worker inside a synchronous cold driver call cannot service a
        // cancellation message. Retire it before accepting any new work.
        if (worker && phase === 'warming') {
            worker.terminate();
            worker = sourceId = undefined;
        } else if (worker && phase !== 'idle') {
            worker.postMessage({type:'cancel', generation});
        }
        phase = 'idle';
        request = status = rank = undefined;
        sent = received = 0;
        reveal(false);
        notify('');
    }

    function fallback(reason) {
        worker?.terminate();
        worker = sourceId = undefined;
        cancel();
        notify('Interpreter active · ' + reason);
    }

    function select(settings) {
        cancel();
        if (settings.mode === 'Interpreter' || (settings.mode === 'Hybrid' && !settings.slots)) return;
        if (!settings.source?.id) return;
        if (settings.mode === 'Auto' && software) {
            notify('Interpreter active · Software rendering detected. Select Hybrid to try acceleration.');
            return;
        }
        if (settings.source.stateful) {
            notify('Interpreter active · This scene keeps state between frames. Stop to compare a single frame.');
            return;
        }
        request = settings.mode === 'Auto'
            ? {...settings, slots:AUTO_SLOTS, kib:AUTO_SOURCE_KIB}
            : settings;
        phase = 'waiting';
    }

    // Drop obsolete frames. Admit at most two outstanding display requests
    // and never let the worker's queue gate an interpreter submission.
    function draw(time) {
        if (sent === received) lastProgress = performance.now();
        worker.postMessage({type:'draw', generation, serial:++sent, time, playing,
            inputs:base.live_inputs()});
    }

    function accept(data) {
        if (data.generation !== generation || phase === 'idle') return;
        if (data.type === 'error') return fallback(data.message);
        if (data.type === 'progress') {
            lastProgress = performance.now();
            return;
        }
        if (data.type !== 'frame') return;
        const {last,scene,error,lost} = data.status;
        if (error || lost || last?.fallback) return fallback(error || last?.fallback || 'Device lost');
        if (!last || scene !== request.source.id || last.scene !== scene ||
            !last.size.every(n => n === request.size)) return fallback('Incompatible worker picture');
        if (last.mode === 'Hybrid' && !last.usedSlots) return fallback('No programs fit the selection');
        status = data.status;
        if (data.rank) rank = data.rank;
        received = Math.max(received, data.serial || 0);
        lastProgress = performance.now();
        if (phase === 'warming') {
            // Compilation can take many frames. Redraw at the current camera,
            // fields and clock before allowing this surface to become visible.
            sourceId = request.source;
            phase = 'catchup';
            const primary = JSON.parse(base.render_status());
            draw(primary.time ?? primary.last.time);
        } else if (phase === 'catchup') {
            phase = 'active';
            reveal(true);
            notify(request.mode === 'Compiled' && last.mode === 'Hybrid'
                ? last.programs + ' programs · Using Hybrid to stay within the compiler budget.' : '');
        }
    }

    function prepare(state) {
        if (!worker) {
            const opened = open(request.size);
            worker = opened.worker;
            const owner = worker;
            worker.onmessage = ({data}) => {
                if (owner !== worker) return;
                try { accept(data); } catch (err) { fallback(String(err)); }
            };
            worker.onerror = event => {
                if (owner === worker) fallback(event.message || 'Worker unavailable');
            };
            worker.onmessageerror = () => {
                if (owner === worker) fallback('Could not receive the accelerated picture');
            };
            worker.postMessage({type:'open', generation, bindings, binary, surface:opened.surface,
                webGPU:state.backend === 'WebGPU'}, [opened.surface]);
        }
        const {source, ...settings} = request;
        phase = 'warming';
        lastProgress = performance.now();
        const changed = sourceId !== source;
        worker.postMessage({type:'prepare', generation, ...settings, source:changed ? source : undefined,
            time:state.time ?? state.last.time, playing, inputs:base.live_inputs()});
        if (changed) sourceId = undefined;
        notify('Interpreter active · Preparing ' + (request.mode === 'Compiled' ? 'Compiled' : 'Hybrid'));
    }

    function advance() {
        if (phase === 'idle') return;
        if (phase !== 'waiting') {
            if ((phase !== 'active' || sent > received) && performance.now() - lastProgress > 30000)
                fallback('Acceleration stopped responding');
            return;
        }
        const state = JSON.parse(base.render_status());
        const frame = state.last;
        if (!frame || frame.scene !== request.source.id || frame.scene !== state.scene ||
            frame.ticket === request.previousTicket || frame.mode !== 'Interpreter' || state.kind !== 'Production') return;
        if (!frame.programs) { phase = 'idle'; return; }
        try { prepare(state); } catch (error) { fallback(String(error)); }
    }

    // The UI reads verified worker receipts synchronously, like the preview.
    const accelerated = {
        render_status:()=>JSON.stringify(status),
        hybrid_ranking:()=>JSON.stringify(rank),
        set_playback:value=>{ playing = value; },
        render_failed:()=>false, render_busy:()=>sent !== received,
        render_can_submit:()=>sent - received < 2,
        render_frame:draw,
    };
    return {select, advance, cancel, fallback,
        current:()=>phase === 'active' ? accelerated : base};
}

// Worker side. One mailbox for the newest pending draw. An old completion
// cannot release credits, change a ranking, or promote a different selection.
function runWorker() {
    let preview, surface, ready, current, queued, running = false, lastInputs;
    let active, lastRank, lastTicket;
    async function initialize(data) {
        surface = data.surface;
        const {default:init, VisualPreview} = await import(data.bindings);
        await init({module_or_path:data.binary});
        preview = await new VisualPreview(surface, data.webGPU);
        if (JSON.parse(preview.render_status()).kind !== 'Production') preview.set_production(true);
    }
    function configure(task) {
        if (surface.width !== task.size || surface.height !== task.size) {
            surface.width = surface.height = task.size;
            preview.resize(task.size, task.size);
        }
        preview.set_native(task.native);
        preview.set_interpreter(JSON.stringify(task.profile));
        preview.set_measurement(task.measure);
        if (task.source) {
            const {text, mod, path, id} = task.source;
            const report = JSON.parse(preview.edit_text(text, mod, path, id, '"reset"'));
            if (report.outcome !== 'refreshed' || report.shown !== id)
                throw Error(report.problem || 'Worker declined the selected scene');
        }
        if (task.mode === 'Compiled') preview.set_compiled(true);
        else {
            preview.set_hybrid(task.slots);
            preview.set_hybrid_source_kib(task.kib);
            if (task.rerank) preview.rank_again();
        }
        lastTicket = JSON.parse(preview.render_status()).last?.ticket;
        lastInputs = lastRank = undefined;
    }
    function inputs(raw) {
        if (raw === lastInputs) return;
        const {camera, fields} = JSON.parse(raw);
        const previous = lastInputs && JSON.parse(lastInputs);
        if (!previous || camera.some((v,i)=>v!==previous.camera[i])) preview.set_camera(...camera);
        for (const {name,value} of fields)
            if (value !== null && !preview.animate_field(name,value)) throw Error('Rejected field '+name);
        lastInputs = raw;
    }
    const turn = () => new Promise(resolve=>setTimeout(resolve, 4));
    async function pump() {
        if (running) return;
        running = true;
        let pending = [], progress;
        try {
            await ready;
            while (queued || pending.length) {
                if (active !== current) {
                    preview.stop_rendering();
                    pending = [];
                    active = current;
                }
                if (preview.render_failed()) throw Error(JSON.parse(preview.render_status()).error);
                if (queued && preview.render_can_submit()) {
                    const task = queued;
                    queued = null;
                    if (task.type === 'prepare') configure(task);
                    inputs(task.inputs);
                    preview.set_playback(!!task.playing);
                    preview.render_frame(task.time);
                    pending.push(task);
                }
                if (pending.length) {
                    const status = JSON.parse(preview.render_status());
                    if (status.error) throw Error(status.error);
                    // The renderer assigns the ticket synchronously on capture.
                    // Two edits at the same clock value still need two receipts.
                    pending.at(-1).ticket ??= status.ticket;
                    // Measure lack of progress, not the sum of successful
                    // startup, preparation, linking and first-frame work.
                    if (pending[0].type === 'prepare' && progress !== status.stage) {
                        progress = status.stage;
                        postMessage({type:'progress', generation:active});
                    }
                    const last = status.last;
                    if (last?.issue && last.ticket !== lastTicket && last.scene === status.scene &&
                        (last.run == null || last.run === status.run)) {
                        const index = pending.findIndex(t => t.ticket === last.ticket);
                        if (index >= 0) {
                            const task = pending[index];
                            pending.splice(0,index+1);
                            lastTicket = last.ticket;
                            let rank;
                            if (last.rankPicture && lastRank !== last.rankRevision) {
                                rank = JSON.parse(preview.hybrid_ranking());
                                lastRank = last.rankRevision;
                            }
                            postMessage({type:'frame',generation:active,serial:task.serial,status,rank});
                        }
                    }
                }
                if (pending.length || queued) await turn();
            }
        } catch (err) {
            postMessage({type:'error',generation:current,message:String(err)});
        } finally {
            running = false;
        }
    }
    self.onmessage = ({data}) => {
        current = data.generation;
        if (data.type === 'open') {
            ready = initialize(data).then(() => {
                postMessage({type:'progress', generation:data.generation});
            });
        } else if (data.type === 'cancel') {
            queued = null;
            if (!running) preview?.stop_rendering();
        } else {
            queued = data;
            pump();
        }
    };
}
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) runWorker();
