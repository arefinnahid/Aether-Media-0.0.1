import React from "react";
import {
  getContextMenuSelectionState,
  type InputContextAction,
  type InputContextMenuState,
} from "../hooks/useInputContextMenu";

export interface InputContextMenuProps {
  menu: InputContextMenuState | null;
  menuRef: React.RefObject<HTMLDivElement | null>;
  onAction: (action: InputContextAction) => void | Promise<void>;
}

export function InputContextMenu({ menu, menuRef, onAction }: InputContextMenuProps) {
  if (!menu) return null;

  const { hasSelection, hasValue } = getContextMenuSelectionState(menu.target);

  return (
    <div
      ref={menuRef}
      className="input-context-menu"
      style={{ left: menu.x, top: menu.y }}
    >
      <div
        className={`input-context-menu-item ${!hasSelection ? "disabled" : ""}`}
        onClick={() => void onAction("cut")}
      >
        <span>Cut</span>
        <span className="shortcut">Ctrl+X</span>
      </div>
      <div
        className={`input-context-menu-item ${!hasSelection ? "disabled" : ""}`}
        onClick={() => void onAction("copy")}
      >
        <span>Copy</span>
        <span className="shortcut">Ctrl+C</span>
      </div>
      <div
        className="input-context-menu-item"
        onClick={() => void onAction("paste")}
      >
        <span>Paste</span>
        <span className="shortcut">Ctrl+V</span>
      </div>
      <div className="input-context-menu-divider" />
      <div
        className={`input-context-menu-item ${!hasValue ? "disabled" : ""}`}
        onClick={() => void onAction("selectAll")}
      >
        <span>Select All</span>
        <span className="shortcut">Ctrl+A</span>
      </div>
      <div
        className={`input-context-menu-item ${!hasValue ? "disabled" : ""}`}
        onClick={() => void onAction("clear")}
      >
        <span>Clear</span>
      </div>
    </div>
  );
}
