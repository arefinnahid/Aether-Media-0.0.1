import test from "node:test";
import assert from "node:assert/strict";
import {
  isTopMenuTargetInside,
  isOverflowMenuTargetInside,
} from "./useTopMenuState.ts";

test("isTopMenuTargetInside detects clicks inside topmenu bar, dropdown, and submenu", () => {
  assert.equal(isTopMenuTargetInside(null), false);
  assert.equal(isTopMenuTargetInside({ closest: () => null }), false);
  assert.equal(
    isTopMenuTargetInside({ closest: (sel) => (sel === ".topmenu-bar" ? {} : null) }),
    true,
  );
  assert.equal(
    isTopMenuTargetInside({ closest: (sel) => (sel === ".topmenu-dropdown" ? {} : null) }),
    true,
  );
  assert.equal(
    isTopMenuTargetInside({ closest: (sel) => (sel === ".topmenu-submenu" ? {} : null) }),
    true,
  );
});

test("isOverflowMenuTargetInside detects clicks inside overflow drop-up or its toggle button", () => {
  const insideNode = { id: "child" };
  const outsideNode = { id: "outside", closest: () => null };
  const toggleBtnTarget = { closest: (sel: string) => (sel === ".overflow-toggle-btn" ? {} : null) };
  const menuEl = { contains: (node: any) => node === insideNode };

  assert.equal(isOverflowMenuTargetInside(menuEl, insideNode), true);
  assert.equal(isOverflowMenuTargetInside(menuEl, toggleBtnTarget), true);
  assert.equal(isOverflowMenuTargetInside(menuEl, outsideNode), false);
  assert.equal(isOverflowMenuTargetInside(null, outsideNode), false);
});
