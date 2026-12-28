// The code editor and compiler messages.
import { EditorView, basicSetup, EditorState, keymap, indentWithTab, cpp, setDiagnostics, lintGutter, HighlightStyle, syntaxHighlighting, indentUnit, tags as t } from '../vendor/codemirror.js';

const look = EditorView.theme({
  '&': { height: '100%', fontSize: '13px', backgroundColor: '#11181b', color: '#dfe8e8' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', lineHeight: '1.5' },
  '.cm-gutters': { backgroundColor: '#11181b', color: '#6f8288', border: 'none' },
  '&.cm-focused': { outline: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#1c272b80' },
  '.cm-cursor': { borderLeftColor: '#f2703a' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: '#2b4a5c !important' },
  '.cm-tooltip, .cm-panels': { backgroundColor: '#1c2629', color: '#e4ecec', border: '1px solid #2c393d' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: '#2b4a5c', color: '#fff' },
}, { dark: true });
const colors = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.modifier], color: '#d99be0' },
  { tag: [t.typeName, t.standard(t.typeName), t.namespace], color: '#7cc4ef' },
  { tag: [t.string, t.processingInstruction], color: '#f0a37c' },
  { tag: [t.number, t.bool], color: '#6fd6b0' },
  { tag: t.comment, color: '#8397a0', fontStyle: 'italic' },
]);

export class Editor {
  constructor(el, { code, onChange, onRun }) {
    this.extensions = [
        keymap.of([{ key: 'Mod-Enter', run: () => { onRun(); return true; } }, { key: 'Mod-s', run: () => true, preventDefault: true }, indentWithTab]),
        basicSetup, cpp(), indentUnit.of('  '), look, syntaxHighlighting(colors), lintGutter(), EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': 'Sketch code' }),
        EditorView.updateListener.of((u) => { if (u.docChanged) onChange(u.state.doc.toString()); }),
    ];
    this.view = new EditorView({ parent: el, state: EditorState.create({ doc: code, extensions: this.extensions }) });
  }
  get code() { return this.view.state.doc.toString(); }
  set code(text) { this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: text }, selection: { anchor: 0 }, scrollIntoView: true }); }
  mark(problems) {
    const doc = this.view.state.doc;
    this.view.dispatch(setDiagnostics(this.view.state, problems.filter((p) => p.line && p.line <= doc.lines).map((p) => {
      const line = doc.line(p.line), from = Math.min(line.from + p.col - 1, line.to);
      return { from, to: Math.max(from, Math.min(line.to, from + (/^\w+/.exec(doc.sliceString(from, line.to))?.[0].length ?? 1))), severity: p.severity, message: p.text };
    })));
  }
  /** Replace everything and forget the undo history (used when switching craft). */
  reset(text) { this.view.setState(EditorState.create({ doc: text, extensions: this.extensions })); }
  goTo(line, col) { const l = this.view.state.doc.line(Math.min(line, this.view.state.doc.lines)); this.view.dispatch({ selection: { anchor: Math.min(l.from + col - 1, l.to) }, scrollIntoView: true }); this.view.focus(); }
}

export function readOnly(el, text) {
  return new EditorView({ parent: el, state: EditorState.create({ doc: text, extensions: [basicSetup, cpp(), EditorView.lineWrapping, look, syntaxHighlighting(colors), EditorState.readOnly.of(true), EditorView.contentAttributes.of({ 'aria-label': 'drone.h, read only' })] }) });
}

// Plain-language help for the errors people hit most.
const HELP = [
  [/unknown type name 'String'/, 'There is no String type here. Use const char*, or print numbers with Serial.print().'],
  [/use of undeclared identifier|no member named|unknown type name|undeclared identifier/, 'Check the spelling against the drone.h tab, and define your own functions above the line that uses them.'],
  [/file not found/, 'Only drone.h, Arduino.h and the standard C++ headers exist here. Delete this line if you do not need it.'],
  [/extraneous closing brace/, 'There is one } too many somewhere above.'],
  [/expected '}'/, 'A { is never closed.'],
  [/redefinition of/, 'The same name is defined twice. If you pasted new code, make sure the old code is gone.'],
];

/** Clang's text output -> a list of problems worth showing. `lines` is how long the sketch is. */
export function parseLog(log, lines = Infinity) {
  const out = [];
  for (const l of log.split('\n')) {
    const m = /^(?:\.\/|\/)?([\w.]+):(\d+):(\d+): (fatal error|error|warning): (.*)$/.exec(l);
    if (m) {
      const mine = m[1] === 'sketch.cpp', severity = m[4] === 'warning' ? 'warning' : 'error', help = severity === 'error' && HELP.find(([re]) => re.test(m[5]))?.[1], body = m[5].replaceAll('sketch::', '');
      out.push({ file: m[1], line: mine ? Math.min(+m[2], lines) : 0, col: +m[2] > lines ? 1 : +m[3], severity, text: (mine ? body : `${m[1]} line ${m[2]}: ${body}`) + (help ? `. ${help}` : '') });
    }
    const u = /undefined symbol: (?:sketch::)?(.*)$/.exec(l);
    if (u) out.push({ line: 0, col: 1, severity: 'error', text: /^(setup|loop)\(\)$/.test(u[1]) ? `Your sketch needs a function: void ${u[1]}` : `${u[1]} is used but never defined` });
  }
  return out;
}
