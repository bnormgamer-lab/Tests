// The RON text editor of the gallery (visual_demo.html), also made for a mission's files. One per page.
// The page gives --bg --line --edge --muted --text --sub --accent --error --warning --mono and the look of
// buttons, .accent (Compile) and select.

const styles = `
    #ron-file { display: block; width: 100%; margin-bottom: 10px; }
    #ron-file[hidden], #warnings:empty { display: none; }
    #editor-container {
        height: min(56vh,560px); min-height: 250px; display: flex; overflow: hidden;
        position: relative; background: var(--bg); border: 1px solid var(--edge); border-radius: 9px;
    }
    #editor-container:focus-within { border-color: var(--accent); }
    #editor-container.has-error { border-color: var(--error); }
    #line-numbers, #ron-input { font: 14px/1.5 var(--mono); padding-block: 12px; }
    #line-numbers {
        position: relative; min-width: 4ch; padding-inline: 6px; text-align: right; color: var(--muted);
        overflow: hidden; user-select: none; border-right: 1px solid var(--line); flex-shrink: 0;
    }
    #line-numbers pre {
        position: relative; z-index: 1; margin: 0; font: inherit; color: inherit; white-space: pre; user-select: none;
    }
    #line-error-highlight { position: absolute; inset-inline: 0; height: 1.5em; background: #713535; display: none; }
    #ron-input {
        min-width: 0; flex: 1; background: transparent; color: #e2e8ed; caret-color: var(--accent);
        border: 0; padding-inline: 12px; resize: none; tab-size: 4; outline: none;
    }
    #warnings {
        margin-top: 10px; padding: 9px 12px; font-size: 13px; overflow-wrap: anywhere;
        border-radius: 7px; background: #332b21; color: var(--warning); max-height: 150px; overflow: auto;
    }
    .warn-line.is-error { color: var(--error); }
    .warn-line.clickable { text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
    .ron-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 14px; }
    .ron-actions button { flex: 1 0 40%; padding-inline: 7px; }
    .shortcuts { display: none; margin: 10px 0 0; font-size: 13px; line-height: 1.5; color: var(--sub); }
    .shortcuts kbd { font: 12px var(--mono); color: var(--text); }
    @media (pointer: coarse) { #ron-file, #line-numbers, #ron-input { font-size: 16px; } }
    @media (min-width: 470px) {
        .ron-actions button { flex: 0 1 auto; padding-inline: 11px; }
        .shortcuts { display: block; }
    }`;

const markup = `
    <select id="ron-file" aria-label="File" hidden></select>
    <div id="editor-container">
        <div id="line-numbers" aria-hidden="true">
            <div id="line-error-highlight"></div>
            <pre id="line-numbers-text"></pre>
        </div>
        <textarea id="ron-input" aria-label="RON source" autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck="false" wrap="off"></textarea>
    </div>
    <div id="warnings" aria-live="polite"></div>
    <div class="ron-actions">
        <button class="accent" id="btn-compile" title="Ctrl+Enter">Compile</button>
        <button id="btn-load">Load file</button>
        <input type="file" id="file-input" accept=".ron" hidden>
        <button id="btn-save" title="Ctrl+S">Save RON</button>
    </div>
    <p class="shortcuts"><kbd>Ctrl</kbd> + <kbd>Enter</kbd> to compile · <kbd>Ctrl</kbd> + <kbd>S</kbd> to save</p>`;

function countLines(text) {
    let count = 1;
    let pos = 0;
    while ((pos = text.indexOf('\n', pos)) !== -1) {
        count++;
        pos++;
    }
    return count;
}

const located = d => d.line !== null && d.column !== null;

// One row per message of a report from crates/towers-demos/src/preview/reports.rs.
// `follow(message)` gives what a click on a message with a line does, or nothing for a plain row.
export function messageRows(report, follow) {
    const rows = [...report.diagnostics];
    if (report.problem) rows.push(report.problem);
    const nodes = rows.map(d => {
        const row = document.createElement('div');
        row.className = 'warn-line';
        if (d.severity === 'error') row.classList.add('is-error');
        const position = located(d) ? `Line ${d.line}, Col ${d.column}: ` : '';
        const place = d.place ? `${d.place}: ` : '';
        row.textContent = `${position}${place}${d.severity}: ${d.message}`;
        const go = located(d) && follow?.(d);
        if (go) {
            row.dataset.line = d.line;
            row.dataset.col = d.column;
            row.classList.add('clickable');
            row.addEventListener('click', () => {
                if (row.isConnected) go();
            });
        }
        return row;
    });
    if (report.omitted !== '0') nodes.push(`${report.omitted} of ${report.total} diagnostics omitted`);
    return nodes;
}

// Build the editor in the element `root`. Buttons already in it join the editor's own. Only compile is needed.
//   compile()   for Compile and Ctrl+Enter
//   files       [{path, text}], or [] until they arrive. More than one gets a menu. A message belongs to the file
//               whose path is its place. A file without a path takes every message.
//   changed()   after the person changes a text. The messages have gone by then, because their lines may have moved.
//   active()    whether keys and buttons act now. Ctrl+S or Command+S saves from anywhere on the page.
//   open()      before a click on a message moves to its line, to bring the text into view
//   load(file)  use a chosen local file. By default its text replaces the open file's.
//   source()    the {path, text} to save. By default the open file.
//   askName     false saves under the file's own name without a question. So does full screen, which the
//               question would close.
export function createRonEditor(root, options) {
    const {compile, changed = () => {}, active = () => true, open = () => {}, load = replaceText,
        source = () => ({path: shown.path, text: textarea.value}), askName = true} = options;
    const own = [...root.children];
    root.insertAdjacentHTML('beforeend', markup);
    root.querySelector('.ron-actions').append(...own);
    const style = document.createElement('style');
    style.textContent = styles;
    document.head.append(style);

    const get = id => root.querySelector('#' + id);
    const menu = get('ron-file');
    const textarea = get('ron-input');
    const messages = get('warnings');
    const fileInput = get('file-input');
    const lineNumsEl = get('line-numbers');
    const lineNumsText = get('line-numbers-text');
    const lineErrorHighlight = get('line-error-highlight');
    const editorContainer = get('editor-container');
    const owner = new AbortController();
    const {signal} = owner;
    let files = [];
    let shown = null;
    let lastLineCount = -1;
    let lastErrorLine = null;

    // Number the lines of the open text and mark the one its file reports.
    function updateLineNumbers() {
        const {errorLine = null} = shown;
        const count = countLines(textarea.value);
        if (count === lastLineCount && errorLine === lastErrorLine) {
            lineNumsEl.scrollTop = textarea.scrollTop;
            return;
        }
        if (count !== lastLineCount) {
            let text = '';
            for (let i = 1; i <= count; i++) {
                text += (i === 1 ? '' : '\n') + i;
            }
            lineNumsText.textContent = text;
            const digits = Math.max(2, String(count).length);
            lineNumsEl.style.minWidth = `${digits + 2}ch`;
            lastLineCount = count;
        }
        lastErrorLine = errorLine;
        editorContainer.classList.toggle('has-error', errorLine !== null);
        if (errorLine !== null && errorLine >= 1 && errorLine <= count) {
            const lh = parseFloat(getComputedStyle(textarea).lineHeight) || 18.2;
            const padTop = parseFloat(getComputedStyle(textarea).paddingTop) || 12;
            lineErrorHighlight.style.top = `${padTop + (errorLine - 1) * lh}px`;
            lineErrorHighlight.style.height = `${lh}px`;
            lineErrorHighlight.style.display = 'block';
        } else {
            lineErrorHighlight.style.display = 'none';
        }
        lineNumsEl.scrollTop = textarea.scrollTop;
    }

    function goToError(line, col) {
        // The catalogue counts Unicode scalars. Textarea offsets count
        // UTF-16 code units and the browser has already normalized LF.
        const lines = textarea.value.split('\n');
        if (line < 1 || line > lines.length) return;
        let offset = 0;
        for (let i = 0; i < line - 1; i++) offset += lines[i].length + 1;
        let column = 1;
        for (const character of lines[line - 1]) {
            if (column++ === col) break;
            offset += character.length;
        }
        textarea.focus();
        textarea.setSelectionRange(offset, offset);
        const height = parseFloat(getComputedStyle(textarea).lineHeight) || 18.2;
        textarea.scrollTop = Math.max(0, (line - 5) * height);
    }

    // The text area holds the open file's text. The others keep theirs here.
    function show(file) {
        if (shown) shown.text = textarea.value;
        shown = file;
        menu.selectedIndex = files.indexOf(file);
        textarea.value = file.text;
        updateLineNumbers();
    }

    // Replace every file and take the old messages away. The open file stays open if its path is still there.
    function setFiles(next) {
        files = next.map(({path, text}) => ({path, text, errorLine: null}));
        menu.replaceChildren(...files.map(file => new Option(file.path)));
        menu.hidden = files.length < 2;
        messages.replaceChildren();
        show(files.find(file => file.path === shown?.path) ?? files[0] ?? {text: ''});
    }

    const fileOf = d => files.find(file => !file.path || file.path === d.place);
    function report(result) {
        for (const file of files) {
            file.errorLine = result.diagnostics.find(d =>
                d.severity === 'error' && located(d) && fileOf(d) === file)?.line ?? null;
        }
        messages.replaceChildren(...messageRows(result, d => fileOf(d) && (() => {
            open();
            const file = fileOf(d);
            if (file && file !== shown) show(file);
            if (file) goToError(d.line, d.column);
        })));
        updateLineNumbers();
    }

    // Take the messages and every red mark away.
    function clear() {
        for (const file of files) file.errorLine = null;
        messages.replaceChildren();
        updateLineNumbers();
    }

    function edited() {
        clear();
        changed();
    }

    async function replaceText(local) {
        const file = shown;
        let text;
        try {
            text = await local.text();
        } catch (error) {
            messages.textContent = 'Cannot read ' + local.name + ' — ' + error;
            return;
        }
        if (!files.includes(file)) return;
        show(file);
        textarea.value = text;
        edited();
    }

    function save() {
        const {path, text} = source();
        const name = (path || 'visual.ron').split('/').at(-1);
        const filename = askName && !document.fullscreenElement ? prompt('Save as:', name) : name;
        if (!filename) return;
        const blob = new Blob([text], { type: 'text/plain' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename.endsWith('.ron') ? filename : filename + '.ron';
        a.click();
        URL.revokeObjectURL(a.href);
    }

    const listen = (target, type, act) =>
        target.addEventListener(type, event => { if (active()) act(event); }, {signal});
    textarea.addEventListener('scroll', () => { lineNumsEl.scrollTop = textarea.scrollTop; }, {signal});
    listen(textarea, 'input', edited);
    listen(textarea, 'keydown', e => {
        if (e.ctrlKey && e.key === 'Enter') {
            e.preventDefault();
            compile();
        }
        if (e.key === 'Tab' && e.ctrlKey && !e.shiftKey) {
            e.preventDefault();
            const start = textarea.selectionStart;
            textarea.value = textarea.value.substring(0, start) + '    ' + textarea.value.substring(textarea.selectionEnd);
            textarea.selectionStart = textarea.selectionEnd = start + 4;
            edited();
        }
    });
    listen(window, 'keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 's') {
            e.preventDefault();
            save();
        }
    });
    listen(menu, 'change', () => {
        show(files[menu.selectedIndex]);
        textarea.setSelectionRange(0, 0);
        textarea.scrollTop = 0;
    });
    listen(get('btn-compile'), 'click', () => compile());
    listen(get('btn-save'), 'click', save);
    listen(get('btn-load'), 'click', () => fileInput.click());
    listen(fileInput, 'change', () => {
        const file = fileInput.files[0];
        if (!file) return;
        fileInput.value = '';
        load(file);
    });
    setFiles(options.files ?? [{text: ''}]);

    return {
        // Call `updateLineNumbers()` after setting textarea.value.
        textarea, messages, setFiles, report, clear, updateLineNumbers,
        // Every file with its present text.
        files() {
            shown.text = textarea.value;
            return files.map(({path, text}) => ({path, text}));
        },
        // Empty `root` and stop listening to the page.
        dispose() {
            owner.abort();
            files = [];
            style.remove();
            root.replaceChildren();
        },
    };
}
