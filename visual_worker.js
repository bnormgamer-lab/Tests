// The UI owns the warm interpreter. This module also runs in a dedicated
// worker which owns the accelerated device for its entire lifetime. No WebGPU
// pipeline or Wasm pointer crosses heaps. Only accepted inputs and receipts do.
const AUTO_SLOTS = 10;
const AUTO_SOURCE_KIB = 1024;

// Gecko currently creates pipelines inline on its shared canvas thread,
// even for createRenderPipelineAsync. WebGPU has no concurrency query.
// Keep this exception here so it can be removed when that backend changes.
export function canCompileLive(backend, userAgent, device) {
    return backend === 'WebGPU' && typeof device?.createRenderPipelineAsync === 'function' &&
        !/\b(?:Gecko|Firefox)\/\d/.test(userAgent);
}

export function createLiveRenderer({base, open, reveal, notify, bindings, binary, platform = globalThis,
    allowBackground = () => true, available = () => true, now = () => performance.now()}) {
    let worker, request, generation = 0, phase = 'idle', publication, selection;
    let status, rank, playing = false, serial = 0, displayed = 0, pausedPreparation = false;
    // The generation whose cancelled work the worker has not finished yet.
    let settling = 0, cancelled = 0, cold = false, note = '';
    const pending = new Map();
    const asyncPipelines = canCompileLive(JSON.parse(base.render_status()).backend,
        platform.navigator.userAgent, platform.GPUDevice?.prototype);
    const decide = (op, options) => base.live_decision(JSON.stringify({op, generation, ...options}));
    const target = () => request.mode === 'Compiled' ? 'Compiled' : 'Hybrid';

    function tell(text, action) {
        note = text;
        notify(text, action);
    }
    const waitingNote = asyncPipelines
        ? 'Interpreter active · Waiting for the previous shader to finish.'
        : 'Waiting for the browser to finish the previous shader.';

    // No browser can recall a compile. Ending its device makes the graphics
    // process wait for it, and every canvas on the page waits behind that.
    // So a worker that may be compiling is never terminated. It settles
    // first and can then take the next scene. See
    // test_docs/failure_reports/FAILURE_visual_demo_scene_switch_during_compile.md
    function cancel() {
        // Revoke the old owner's authority before another message can arrive.
        if (serial) decide('cancel');
        ++generation;
        if (worker && serial) {
            worker.postMessage({type:'cancel',generation});
            if (pending.size) {
                settling = generation;
                cancelled = now();
                cold = phase === 'warming';
            }
        }
        pending.clear();
        phase = 'idle';
        pausedPreparation = false;
        request = status = rank = undefined;
        serial = displayed = 0;
        reveal(false);
        tell(holding() && cold ? waitingNote : '');
    }

    // Give up this worker. One that may be compiling closes itself later.
    function retire() {
        if (asyncPipelines && (pending.size || settling)) worker?.postMessage({type:'close'});
        else worker?.terminate();
        worker = publication = selection = undefined;
        settling = 0;
    }

    function fallback(reason) {
        retire();
        cancel();
        tell('Interpreter active · ' + reason);
    }

    // Wait for the cancelled work, but not for ever. The renderer in a
    // background worker gives up after 30 seconds and is then of no use.
    function waiting() {
        if (settling && now() - cancelled >= (asyncPipelines ? 30000 : 60000)) {
            retire();
            settled();
        }
        return settling !== 0;
    }

    // A synchronous link blocks the graphics thread that all canvases share.
    // A draw on the page would then block the page itself. The page leaves
    // its canvas alone while this is true.
    const holding = () => !asyncPipelines && waiting();

    // The cancelled work is over, or its worker is no longer ours.
    function settled() {
        settling = 0;
        if (phase === 'offered') offerPreparation();
        else if (note === waitingNote) tell('');
    }

    function idle(data) {
        if (data.generation !== settling) return;
        settling = 0;
        if (data.failed) retire();
        else ({publication,selection} = data);
        settled();
    }

    function select(settings) {
        cancel();
        if (settings.mode === 'Interpreter' || (settings.mode === 'Hybrid' && !settings.slots)) return;
        if (!settings.source?.id || !settings.size) return;
        if (!available()) return tell('Interpreter active · Background rendering unavailable. Stop to compare one frame.');
        const accepted = JSON.parse(base.render_status());
        if (!accepted.reproducible) {
            tell('Interpreter active · This scene keeps state between frames. Stop to compare a single frame.');
            return;
        }
        // A size without a height is a square.
        request = {...settings,height:settings.height ?? settings.size,
            publication:accepted.publication,selection:accepted.selection,
            ...settings.mode === 'Auto' ? {slots:AUTO_SLOTS,kib:AUTO_SOURCE_KIB} : {}};
        phase = 'waiting';
        if (settling && cold) tell(waitingNote);
    }

    function post(type, time, inputs, settings) {
        if (pending.size >= 2) throw Error('Worker capacity exceeded');
        ++serial;
        const raw = decide('issue', {serial, inputs, time:Object.is(time,-0)?'-0':String(time),
            mode:target(), slots:request.slots, sourceKiB:request.kib});
        pending.set(serial,{time,inputs,progress:now()});
        worker.postMessage({type,generation,serial,time,playing,inputs:raw,...settings});
    }
    const snapshot = () => base.live_inputs();
    function draw(time, inputs = snapshot()) {
        post('draw', time, inputs);
    }

    function accept(data) {
        if (data.generation !== generation || phase === 'idle') return;
        if (data.type === 'error') return fallback(data.message);
        const task = pending.get(data.serial);
        if (!task) return;
        if (data.type === 'decision') {
            const {op,step,generation:g,serial:s} = JSON.parse(data.raw);
            if (!['rank','source'].includes(op) || g !== generation || s !== data.serial)
                throw Error('Mismatched preparation request');
            const raw = base.live_decision(data.raw);
            worker.postMessage({type:'reply',generation,serial:s,op,step,raw});
            task.progress = now();
            return;
        }
        if (data.type === 'progress') {
            if (task.stage !== data.stage) {
                task.progress = now();
                task.stage = data.stage;
            }
            return;
        }
        const settle = foreground => {
            decide('settle',{serial:data.serial,foreground});
            pending.delete(data.serial);
        };
        if (data.type === 'coalesced') return settle(false);
        if (data.type !== 'frame') return;
        const {last,scene,error,lost,completed,run} = data.status;
        if (error || lost || last?.fallback) return fallback(error || last?.fallback || 'Device lost');
        const receipt = completed.find(r=>String(r.ticket)===data.ticket);
        if (!receipt?.issue || receipt.run !== run || receipt.issue.device !== data.issue.device ||
            receipt.issue.request !== data.issue.request || !Object.is(task.time,receipt.time))
            return fallback('Unverified worker picture');
        // A late success settles only its own reservation. A newer issue
        // remains visible and keeps its measurement and exact Stop inputs.
        if (data.serial < displayed || String(last?.ticket) !== data.ticket) return settle(false);
        if (last.issue?.device !== receipt.issue.device || last.issue?.request !== receipt.issue.request ||
            !Object.is(last.time, receipt.time) || scene !== request.source.id || last.scene !== scene || last.run !== run ||
            last.size[0] !== request.size || last.size[1] !== request.height || (last.requestedMode ?? last.mode) !== target())
            return fallback('Incompatible worker picture');
        if (last.mode === 'Hybrid' && !last.usedSlots) return fallback('No programs fit the selection');
        if (data.rank) rank = data.rank;
        if (phase === 'warming') {
            settle(false);
            ({publication,selection}=request);
            phase = 'catchup';
            const primary = JSON.parse(base.render_status());
            draw(primary.time ?? primary.last.time);
            return;
        }
        if (phase === 'catchup') {
            const current = JSON.parse(base.render_status());
            const time = current.time ?? current.last.time;
            // Play, seek and camera edits can retire the primary run.
            // Rust keeps only previously admitted worker generations.
            if ((current.run !== request.run && current.liveGeneration !== generation) ||
                current.publication !== publication ||
                current.selection !== selection || current.error || current.lost) return cancel();
            // Input handlers and a worker completion can run before the next
            // animation turn. Compare the raw snapshot, preserving signed zero.
            const inputs = snapshot();
            if (task.changed || inputs !== task.inputs || (!playing && !Object.is(task.time,time))) {
                if (pausedPreparation) return interruptPaused();
                settle(false);
                draw(time,inputs);
                return;
            }
        }
        settle(true);
        displayed = data.serial;
        status = data.status;
        status.asyncPipeline = asyncPipelines;
        if (phase === 'catchup') {
            phase = 'active';
            reveal(true, pausedPreparation);
            tell(pausedPreparation ? last.mode + ' ready · Press Play to resume.' : activeNote());
            pausedPreparation = false;
        }
    }

    function activeNote() {
        return request.mode === 'Compiled' && status.last.mode === 'Hybrid'
            ? status.last.programs + ' programs · Using Hybrid to stay within the compiler budget.' : '';
    }

    function prepare(state) {
        if (!worker) {
            const opened = open(request.size, request.height);
            worker = opened.worker;
            const owner = worker;
            worker.onmessage = ({data}) => {
                if (owner !== worker) return;
                if (data.type === 'idle') return idle(data);
                try { accept(data); } catch (err) { fallback(String(err)); }
            };
            const lost = reason => {
                if (owner !== worker) return;
                if (!settling) return fallback(reason);
                // Its request was already cancelled. The current scene opens another.
                retire();
                settled();
            };
            worker.onerror = event => lost(event.message || 'Worker unavailable');
            worker.onmessageerror = () => lost('Could not receive the accelerated picture');
            worker.postMessage({type:'open', generation, bindings, binary, surface:opened.surface,
                webGPU:state.backend === 'WebGPU', asyncPipelines}, [opened.surface]);
        }
        const {source, ...settings} = request;
        request.run = state.run;
        phase = 'warming';
        post('prepare',state.time ?? state.last.time,base.live_inputs(),{
            ...settings,source:publication !== request.publication ? source : undefined,
            visual:selection !== request.selection ? source.id : undefined,
        });
        tell(pausedPreparation ? 'Paused · Preparing ' + target() + '. Play cancels preparation.'
            : 'Interpreter active · Preparing ' + target());
    }

    function offerPreparation() {
        phase = 'offered';
        tell(holding() && cold ? waitingNote : 'Interpreter active · Pause to compile on this browser.', target());
    }
    function preparePaused() {
        if (phase !== 'offered') return;
        pausedPreparation = true;
        phase = 'waiting';
        tell('Pausing for ' + target() + '…');
    }

    function interruptPaused() {
        if (!pausedPreparation) return;
        const settings = request;
        cancel();
        request = settings;
        offerPreparation();
    }

    function advance({playing:play, dirty} = {}) {
        if (phase === 'active' && !playing && play) tell(activeNote());
        playing = !!play;
        if (phase === 'idle' || phase === 'offered') return;
        if (pausedPreparation ? (playing || (dirty && phase !== 'waiting')) :
            (pending.size && phase !== 'active' && !allowBackground())) {
            const settings = request;
            cancel();
            request = settings;
            offerPreparation();
            return;
        }
        if (phase !== 'waiting') {
            const timeout = pausedPreparation && phase === 'warming' ? 60000 : 30000;
            for (const task of pending.values()) {
                if (phase === 'catchup' && dirty) task.changed = true;
                if (now() - task.progress >= timeout) return fallback('Acceleration stopped responding');
            }
            return;
        }
        // The next scene gets the same warm worker as soon as it has settled.
        // However often the scene changes, one old compile is left running.
        if (waiting()) return;
        if (base.render_failed() || !base.render_can_submit() ||
            (pausedPreparation && (dirty || base.render_busy()))) return;
        const state = JSON.parse(base.render_status());
        const frame = state.last;
        if (!frame?.issue || frame.run !== state.run || frame.scene !== request.source.id ||
            frame.scene !== state.scene || state.publication !== request.publication ||
            state.selection !== request.selection || state.suspended || state.error || state.lost ||
            frame.ticket === request.previousTicket || frame.mode !== 'Interpreter' || state.kind !== 'Production') return;
        if (!frame.programs) return fallback('No programs in this picture');
        if (!pausedPreparation && !(asyncPipelines && allowBackground())) return offerPreparation();
        try { prepare(state); } catch (error) { fallback(String(error)); }
    }

    const accelerated = {
        render_status:()=>JSON.stringify(status),
        hybrid_ranking:()=>JSON.stringify(rank),
        set_playback:value=>{ playing = value; },
        render_failed:()=>false, render_busy:()=>pending.size !== 0,
        render_can_submit:()=>pending.size < 2,
        render_frame:draw,
    };
    return {select, advance, cancel, fallback, preparePaused, interruptPaused, asyncPipelines,
        restore:()=>{ if (phase === 'active') { decide('restore'); return status.last.time; } },
        dispose:()=>{worker?.terminate();worker=undefined;settling=0;cancel();},
        holding,
        preparingPaused:()=>pausedPreparation,
        current:()=>phase === 'active' ? accelerated : base};
}

// Production wgpu creates an opaque handle, pops its error scopes and
// awaits the checks before passing that handle to setPipeline. Tie the
// asynchronous link to that existing wait. Only this worker's device and
// the encoders it returns are adapted. The browser receives real pipelines.
// Returns a function that reports how many of those links are unfinished.
export function enableAsyncPipelines(device) {
    if (typeof device?.createRenderPipelineAsync !== 'function')
        throw Error('Asynchronous pipeline creation unavailable');
    const linked = new WeakMap();
    const pop = device.popErrorScope.bind(device);
    const encode = device.createCommandEncoder.bind(device);
    let pending = [], linking = 0;
    device.createRenderPipeline = descriptor => {
        const handle = {};
        ++linking;
        pending.push(device.createRenderPipelineAsync(descriptor).finally(() => { --linking; })
            .then(pipeline => [handle,pipeline]));
        return handle;
    };
    // wgpu 29 treats a rejected pop promise as success. Deliver failures as
    // errors it understands, preserving any error from the real scope.
    const failure = error => new GPUValidationError(String(error));
    device.popErrorScope = () => {
        const scope = pop().catch(failure);
        if (!pending.length) return scope;
        const ready = Promise.all(pending).then(entries => ({entries}), error => ({error:failure(error)}));
        pending = [];
        return Promise.all([scope, ready]).then(([error, result]) => {
            if (error || result.error) return error ?? result.error;
            for (const [handle,pipeline] of result.entries) linked.set(handle,pipeline);
            return null;
        });
    };
    device.createCommandEncoder = descriptor => {
        const encoder = encode(descriptor);
        const begin = encoder.beginRenderPass.bind(encoder);
        encoder.beginRenderPass = options => {
            const pass = begin(options);
            const bind = pass.setPipeline.bind(pass);
            pass.setPipeline = handle => {
                const pipeline = linked.get(handle);
                if (!pipeline) throw Error('Worker pipeline is not ready');
                bind(pipeline);
            };
            return pass;
        };
        return encoder;
    };
    return () => linking;
}

// Worker side. One mailbox for the newest pending draw. An old completion
// cannot release credits, change a ranking, or promote a different selection.
function runWorker() {
    let preview, surface, ready, current, queued, running = false, decision, lastRank;
    let linking = () => 0, loaded;
    const pending = new Map();
    async function initialize(data) {
        surface = data.surface;
        const {default:init, VisualPreview} = await import(data.bindings);
        await init({module_or_path:data.binary});
        if (!data.webGPU || !data.asyncPipelines) {
            preview = await new VisualPreview(surface, data.webGPU);
        } else {
            // Capture the device when the renderer configures this surface.
            // A second getContext on a transferred canvas can fail on Firefox.
            const getContext = surface.getContext.bind(surface);
            let device, context;
            surface.getContext = (name, ...args) => {
                if (name !== 'webgpu') throw Error('Worker WebGPU unavailable');
                context = getContext(name, ...args);
                const configure = context.configure.bind(context);
                context.configure = options => {
                    configure(options);
                    device = options.device;
                };
                return context;
            };
            try {
                preview = await new VisualPreview(surface, true);
            } finally {
                delete surface.getContext;
                if (context) delete context.configure;
            }
            linking = enableAsyncPipelines(device);
        }
        if (JSON.parse(preview.render_status()).kind !== 'Production') preview.set_production(true);
        preview.configure_worker(raw => new Promise((resolve,reject)=>{
            const {generation,serial,op,step} = JSON.parse(raw);
            if (decision || generation !== current || !pending.has(serial))
                return reject(Error('No matching preparation'));
            decision = {generation,serial,op,step,resolve,reject};
            postMessage({type:'decision',generation,serial,raw});
        }));
    }
    function configure(task) {
        const {size:width, height = width} = task;
        if (surface.width !== width || surface.height !== height) {
            if (surface.width !== width) surface.width = width;
            if (surface.height !== height) surface.height = height;
            preview.resize(width, height);
        }
        preview.set_native(task.native);
        preview.set_interpreter(JSON.stringify(task.profile));
        preview.set_measurement(task.measure);
        loaded = undefined;
        if (task.source) {
            const {text, mod, path, id} = task.source;
            const report = JSON.parse(preview.open_scene(text, mod, path, id, '"reset"'));
            if (report.outcome !== 'refreshed' || report.shown !== id)
                throw Error(report.problem || 'Worker declined the selected scene');
        } else if (task.visual) {
            const report = JSON.parse(preview.show_visual(task.visual));
            if (report.outcome !== 'shown' || report.shown !== task.visual)
                throw Error('Worker declined the selected Visual');
        }
        loaded = {publication:task.publication,selection:task.selection};
        if (task.mode === 'Compiled') preview.set_compiled(true);
        else {
            preview.set_hybrid(task.slots);
            preview.set_hybrid_source_kib(task.kib);
        }
        lastRank = undefined;
    }

    const turn = () => new Promise(resolve=>setTimeout(resolve, 4));
    async function pump() {
        if (running) return;
        running = true;
        try {
            await ready;
            while (queued || pending.size) {
                if (preview.render_failed()) throw Error(JSON.parse(preview.render_status()).error);
                if (queued && preview.render_can_submit()) {
                    if (queued.type === 'prepare' && !queued.configured) {
                        configure(queued);
                        queued.configured = true;
                    }
                    // A resize can temporarily withdraw capacity.
                    if (preview.render_can_submit()) {
                        const task = queued;
                        queued = null;
                        preview.set_playback(!!task.playing);
                        pending.set(task.serial,task);
                        task.ticket = preview.apply_live_inputs(task.inputs,current,task.serial);
                    }
                }
                if (pending.size) {
                    const status = JSON.parse(preview.render_status());
                    if (status.error || status.lost) throw Error(status.error || 'Device lost');
                    for (const [serial,task] of pending) {
                        const ticket = task.ticket;
                        if (task.type === 'prepare' && task.stage !== status.stage) {
                            task.stage = status.stage;
                            postMessage({type:'progress',generation:current,serial,stage:task.stage});
                        }
                        const receipt = status.completed.find(row=>String(row.ticket)===ticket);
                        if (!receipt?.issue || receipt.run !== status.run) continue;
                        pending.delete(serial);
                        let rank;
                        const last = status.last;
                        if (String(last?.ticket) === ticket && last.rankPicture && lastRank !== last.rankRevision) {
                            rank = JSON.parse(preview.hybrid_ranking());
                            lastRank = last.rankRevision;
                        }
                        postMessage({type:'frame',generation:current,serial,ticket,issue:receipt.issue,status,rank});
                    }
                }
                if (pending.size || queued) await turn();
            }
        } catch (err) {
            postMessage({type:'error',generation:current,message:String(err)});
        } finally {
            running = false;
        }
    }
    function abandon() {
        queued = null;
        pending.clear();
        decision?.reject(Error('Cancelled'));
        decision = undefined;
        preview?.stop_rendering();
    }
    // Wait until nothing started here is still running in the browser. A
    // failed renderer can stop waiting for a link before the link ends.
    async function settle() {
        await ready;
        while (linking() || (!preview.render_failed() && preview.render_busy())) await turn();
    }
    self.onmessage = ({data}) => {
        const {generation,serial,type} = data;
        if (type === 'close') {
            abandon();
            settle().catch(() => {}).then(() => self.close());
            return;
        }
        if (type === 'reply') {
            if (decision && ['generation','serial','op','step'].every(k=>decision[k]===data[k])) {
                const {resolve} = decision;
                decision = undefined;
                resolve(data.raw);
            }
            return;
        }
        if (type === 'open' && !ready) {
            current = generation;
            ready = initialize(data);
        } else if (type === 'cancel' && generation > current) {
            current = generation;
            abandon();
            settle().then(() => preview.render_failed(), () => true)
                .then(failed => postMessage({type:'idle',generation,failed,...loaded}));
        } else if (type === 'prepare' && generation >= current && !pending.size && !queued) {
            current = generation;
            queued = data;
            pump();
        } else if (type === 'draw' && generation === current) {
            if (queued) postMessage({type:'coalesced',generation,serial:queued.serial});
            queued = data;
            pump();
        }
    };
}
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) runWorker();
