// The cut lists are the measured PG.21 partitions for tree12, tree20-k1-c
// and tree28-w3-c. Keep each tree fixed while varying instruction width.
export const interpreterTrees = {
    stock: 'stock',
    12: '32,19,16,1,0,0,0,30,22,0,0,0,46,36,0,0,80,53,0,0,82,0,0',
    20: '32,19,16,1,0,3,0,0,0,30,24,20,0,22,0,0,0,0,47,34,0,43,37,0,39,0,0,0,81,53,0,80,58,0,0,0,82,0,0',
    28: '32,19,16,3,1,0,0,0,0,30,24,20,0,22,0,0,0,0,47,36,33,0,34,0,0,46,39,38,0,0,43,41,0,0,0,0,81,53,0,80,58,55,0,0,64,0,0,0,82,0,84,0,86,0,0',
};

export function interpreterPreset(key = 'adreno') {
    const stock = {
        words: 2, locals: 16, inputs: 'all', writers: 'all', fusion: 'pair',
        compact_load: false, compact_store: false, stack: 0, dispatch: 'switch', groups: 'stock',
    };
    switch (key) {
        case 'pg19a': return {...stock, fusion: 'separate'};
        case 'pg21': return stock;
        case 'adreno':
            return {...stock, dispatch: 'grouped', groups: interpreterTrees[28],
                words: 3, compact_load: true, compact_store: true};
        case 'amd':
            return {...stock, dispatch: 'grouped', groups: interpreterTrees[20],
                stack: 1, compact_load: true, compact_store: true};
        default: throw new RangeError('Unknown interpreter preset');
    }
}

// Probe at page startup, before creating a device. A software WebGPU
// adapter may coexist with ordinary WebGL2. Unknown capabilities leave
// the normal WebGPU preference intact.
export async function backendPolicy(gpu, search, probe = true) {
    const backend = new URLSearchParams(search).get('backend');
    const allowWebGPU = !!gpu && backend !== 'webgl2';
    let fallback = false;
    if (allowWebGPU && probe && gpu.requestAdapter) {
        try {
            const adapter = await gpu.requestAdapter();
            fallback = adapter?.info?.isFallbackAdapter === true;
        } catch { /* Still try normal device initialization. */ }
    }
    return {allowWebGPU, fallback, preferGL: fallback && backend !== 'webgpu'};
}

// A canvas cannot switch context types. Try the other API once, on a
// fresh canvas. A mission may retry device startup, never an issued play.
export async function openRenderer({allowWebGPU, preferGL}, canvas, open, replace, retryable = () => true) {
    try {
        return await open(canvas, allowWebGPU && !preferGL);
    } catch (first) {
        if (!allowWebGPU || !retryable(first)) throw first;
        const retry = preferGL ? 'WebGPU' : 'WebGL2';
        const fresh = canvas.cloneNode(false);
        canvas.replaceWith(fresh);
        replace(fresh, retry);
        try {
            return await open(fresh, preferGL);
        } catch (second) {
            if (!retryable(second)) throw second;
            throw new Error(first + ' · ' + retry + ' fallback failed — ' + second);
        }
    }
}
