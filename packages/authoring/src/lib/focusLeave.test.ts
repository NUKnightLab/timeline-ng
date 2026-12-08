/**
 * @vitest-environment happy-dom
 *
 * The cases here are the focus moves a browser actually produces around an
 * open inline editor; the DOM only has to answer `contains`, which happy-dom
 * does without layout.
 */
import { describe, it, expect } from 'vitest';
import {
  focusLeftContainer,
  isAuthorTyping,
  stillTyping,
  TYPING_GRACE_MS,
} from './focusLeave.ts';

function tree() {
  const page = document.createElement('div'); // the editor's scroll container
  const editor = document.createElement('div'); // .media-editor-inline
  const tab = document.createElement('button'); // a control inside the editor
  const elsewhere = document.createElement('button'); // a control outside it
  editor.append(tab);
  page.append(editor);
  document.body.replaceChildren(page, elsewhere);
  return { page, editor, tab, elsewhere };
}

describe('focusLeftContainer', () => {
  it('stays open when focus moves to a control inside the editor', () => {
    const { editor, tab } = tree();
    expect(focusLeftContainer(editor, tab, true)).toBe(false);
  });

  it('leaves when focus moves to a control outside the editor', () => {
    const { editor, elsewhere } = tree();
    expect(focusLeftContainer(editor, elsewhere, false)).toBe(true);
  });

  it('stays open when pressing a non-focusable part drops focus to an ancestor', () => {
    // Clicking the upload dropzone's label: the pointer is inside, but the
    // browser hands focus up to the editor's scroll container.
    const { page, editor } = tree();
    expect(focusLeftContainer(editor, page, true)).toBe(false);
  });

  it('leaves when the press that dropped focus to an ancestor was outside', () => {
    const { page, editor } = tree();
    expect(focusLeftContainer(editor, page, false)).toBe(true);
  });

  it('falls back to the pointer when focus goes nowhere', () => {
    const { editor } = tree();
    expect(focusLeftContainer(editor, null, true)).toBe(false);
    expect(focusLeftContainer(editor, null, false)).toBe(true);
  });
});

describe('isAuthorTyping', () => {
  function build(inner: string): { root: HTMLElement; find: (sel: string) => HTMLElement } {
    const root = document.createElement('div');
    root.innerHTML = inner;
    document.body.append(root);
    return { root, find: (sel) => root.querySelector(sel) as HTMLElement };
  }

  it.each(['input', 'textarea', 'select'])('counts a focused <%s>', (tag) => {
    const { root, find } = build(`<${tag}></${tag}>`);
    expect(isAuthorTyping(root, find(tag))).toBe(true);
  });

  it('counts a focused contenteditable, which is how rich text arrives', () => {
    const { root, find } = build('<div contenteditable="true" id="prose"></div>');
    expect(isAuthorTyping(root, find('#prose'))).toBe(true);
  });

  // Otherwise the panel would stay stale until the author clicked away from a
  // button they were only about to press.
  it('does not count a focused button', () => {
    const { root, find } = build('<button type="button">Delete</button>');
    expect(isAuthorTyping(root, find('button'))).toBe(false);
  });

  it('does not count a field in some other panel', () => {
    const { root } = build('<input />');
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    expect(isAuthorTyping(root, elsewhere)).toBe(false);
  });

  it('is false when nothing has focus, or there is no panel', () => {
    const { root, find } = build('<input />');
    expect(isAuthorTyping(root, null)).toBe(false);
    expect(isAuthorTyping(null, find('input'))).toBe(false);
  });
});

describe('stillTyping', () => {
  function build(html: string) {
    const root = document.createElement('div');
    root.innerHTML = html;
    document.body.replaceChildren(root);
    return { root, find: (sel: string) => root.querySelector(sel) };
  }

  const NOW = 1_000_000;

  it('counts a field whose author typed a moment ago', () => {
    const { root, find } = build('<input />');
    expect(stillTyping(root, find('input'), NOW - 200, NOW)).toBe(true);
  });

  it('stops counting once the keystrokes have stopped', () => {
    const { root, find } = build('<input />');
    // The Safari case: clicking a button there leaves the caret in the field,
    // so focus alone never lapses and incoming edits were deferred for good.
    expect(stillTyping(root, find('input'), NOW - TYPING_GRACE_MS - 1, NOW)).toBe(false);
  });

  it('does not count a caret that has never typed', () => {
    const { root, find } = build('<input />');
    expect(stillTyping(root, find('input'), 0, NOW)).toBe(false);
  });

  it('still needs the focus, however recent the keystroke', () => {
    const { root, find } = build('<input /><button type="button">Go</button>');
    expect(stillTyping(root, find('button'), NOW, NOW)).toBe(false);
    expect(stillTyping(root, null, NOW, NOW)).toBe(false);
  });
});
