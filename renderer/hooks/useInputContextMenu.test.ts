import test from "node:test";
import assert from "node:assert/strict";
import {
  isContextMenuTargetElement,
  computeContextMenuPosition,
  getContextMenuSelectionState,
  executeInputEditAction,
} from "./useInputContextMenu.ts";

class MockInputElement {
  type: string;
  private _value: string;
  selectionStart: number;
  selectionEnd: number;
  focused = false;
  selected = false;
  dispatchedEvents: any[] = [];

  constructor(type = "text", value = "", selectionStart = 0, selectionEnd = 0) {
    this.type = type;
    this._value = value;
    this.selectionStart = selectionStart;
    this.selectionEnd = selectionEnd;
  }

  get value() {
    return this._value;
  }

  set value(v: string) {
    this._value = v;
  }

  focus() {
    this.focused = true;
  }

  select() {
    this.selected = true;
  }

  dispatchEvent(ev: any) {
    this.dispatchedEvents.push(ev);
    return true;
  }
}

class MockTextAreaElement {
  value = "";
  selectionStart = 0;
  selectionEnd = 0;
  focused = false;
  selected = false;

  focus() {
    this.focused = true;
  }

  select() {
    this.selected = true;
  }
}

test("isContextMenuTargetElement matches text inputs and textareas only", () => {
  const origInput = (globalThis as any).HTMLInputElement;
  const origTextarea = (globalThis as any).HTMLTextAreaElement;
  (globalThis as any).HTMLInputElement = MockInputElement;
  (globalThis as any).HTMLTextAreaElement = MockTextAreaElement;

  try {
    for (const type of ["text", "search", "url", "email", "password", "tel", "number", ""]) {
      assert.equal(isContextMenuTargetElement(new MockInputElement(type)), true);
    }
    assert.equal(isContextMenuTargetElement(new MockInputElement("checkbox")), false);
    assert.equal(isContextMenuTargetElement(new MockInputElement("range")), false);
    assert.equal(isContextMenuTargetElement(new MockTextAreaElement()), true);
    assert.equal(isContextMenuTargetElement({ tagName: "DIV" }), false);
  } finally {
    (globalThis as any).HTMLInputElement = origInput;
    (globalThis as any).HTMLTextAreaElement = origTextarea;
  }
});

test("computeContextMenuPosition clamps coordinates within viewport margins", () => {
  assert.deepEqual(computeContextMenuPosition(100, 120, 1280, 720), { x: 100, y: 120 });
  assert.deepEqual(computeContextMenuPosition(1250, 700, 1280, 720), { x: 1080, y: 500 });
});

test("getContextMenuSelectionState derives selection and non-empty state", () => {
  assert.deepEqual(
    getContextMenuSelectionState({ selectionStart: 2, selectionEnd: 5, value: "hello" }),
    { hasSelection: true, hasValue: true },
  );
  assert.deepEqual(
    getContextMenuSelectionState({ selectionStart: 2, selectionEnd: 2, value: "hello" }),
    { hasSelection: false, hasValue: true },
  );
  assert.deepEqual(
    getContextMenuSelectionState({ selectionStart: 0, selectionEnd: 0, value: "" }),
    { hasSelection: false, hasValue: false },
  );
});

test("executeInputEditAction runs cut, copy, paste, selectAll, and clear accurately", async () => {
  const execCalls: Array<[string, boolean | undefined, string | undefined]> = [];
  const origDocument = (globalThis as any).document;
  const origWindow = (globalThis as any).window;
  const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const origEvent = (globalThis as any).Event;

  (globalThis as any).document = {
    execCommand: (cmd: string, showUI?: boolean, value?: string) => {
      execCalls.push([cmd, showUI, value]);
      return true;
    },
  };
  (globalThis as any).window = {
    HTMLInputElement: { prototype: MockInputElement.prototype },
  };
  (globalThis as any).Event = class {
    type: string;
    bubbles?: boolean;
    constructor(type: string, init?: { bubbles?: boolean }) {
      this.type = type;
      this.bubbles = init?.bubbles;
    }
  };

  let clipboardText = "pasted text";
  let rejectClipboard = false;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      clipboard: {
        readText: async () => {
          if (rejectClipboard) throw new Error("denied");
          return clipboardText;
        },
      },
    },
  });

  try {
    const input = new MockInputElement("text", "abc", 0, 2) as any;

    await executeInputEditAction(input, "cut");
    await executeInputEditAction(input, "copy");
    await executeInputEditAction(input, "paste");
    rejectClipboard = true;
    await executeInputEditAction(input, "paste");
    await executeInputEditAction(input, "selectAll");
    await executeInputEditAction(input, "clear");

    assert.equal(input.focused, true);
    assert.equal(input.selected, true);
    assert.equal(input.value, "");
    assert.equal(input.dispatchedEvents.length, 1);
    assert.equal(input.dispatchedEvents[0].type, "input");
    assert.equal(input.dispatchedEvents[0].bubbles, true);
    assert.deepEqual(execCalls, [
      ["cut", undefined, undefined],
      ["copy", undefined, undefined],
      ["insertText", false, "pasted text"],
      ["paste", undefined, undefined],
    ]);
  } finally {
    (globalThis as any).document = origDocument;
    (globalThis as any).window = origWindow;
    if (origNavigatorDesc) {
      Object.defineProperty(globalThis, "navigator", origNavigatorDesc);
    }
    (globalThis as any).Event = origEvent;
  }
});
