import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importTsxModule } from "../test-utils/tsx-test-loader.ts";

test("InputContextMenu renders null when closed and renders menu items with expected disabled states when open", async () => {
  const { InputContextMenu } = await importTsxModule("renderer/components/InputContextMenu.tsx");
  const noopRef = { current: null };
  const noopAction = () => {};

  const closedHtml = renderToStaticMarkup(
    React.createElement(InputContextMenu, {
      menu: null,
      menuRef: noopRef,
      onAction: noopAction,
    }),
  );
  assert.equal(closedHtml, "");

  const withSelectionHtml = renderToStaticMarkup(
    React.createElement(InputContextMenu, {
      menu: {
        x: 42,
        y: 84,
        target: { selectionStart: 0, selectionEnd: 4, value: "test" } as any,
      },
      menuRef: noopRef,
      onAction: noopAction,
    }),
  );
  assert.match(withSelectionHtml, /class="input-context-menu"/);
  assert.match(withSelectionHtml, /left:42px;top:84px/);
  assert.match(withSelectionHtml, /Cut/);
  assert.match(withSelectionHtml, /Copy/);
  assert.match(withSelectionHtml, /Paste/);
  assert.match(withSelectionHtml, /Select All/);
  assert.match(withSelectionHtml, /Clear/);
  assert.equal(withSelectionHtml.includes("disabled"), false);

  const emptyInputHtml = renderToStaticMarkup(
    React.createElement(InputContextMenu, {
      menu: {
        x: 10,
        y: 20,
        target: { selectionStart: 0, selectionEnd: 0, value: "" } as any,
      },
      menuRef: noopRef,
      onAction: noopAction,
    }),
  );
  const disabledMatches = emptyInputHtml.match(/disabled/g) ?? [];
  assert.equal(disabledMatches.length, 4);
});
