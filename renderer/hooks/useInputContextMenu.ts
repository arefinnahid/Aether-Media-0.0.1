import { useCallback, useEffect, useRef, useState } from "react";

export type InputContextAction = "cut" | "copy" | "paste" | "selectAll" | "clear";

export type InputContextTarget = HTMLInputElement | HTMLTextAreaElement;

export interface InputContextMenuState {
  x: number;
  y: number;
  target: InputContextTarget;
}

const TEXT_INPUT_TYPES = ["text", "search", "url", "email", "password", "tel", "number", ""];

export function isContextMenuTargetElement(el: unknown): el is InputContextTarget {
  if (typeof HTMLInputElement !== "undefined" && el instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.includes(el.type);
  }
  if (typeof HTMLTextAreaElement !== "undefined" && el instanceof HTMLTextAreaElement) {
    return true;
  }
  return false;
}

export function computeContextMenuPosition(
  clientX: number,
  clientY: number,
  innerWidth: number,
  innerHeight: number,
): { x: number; y: number } {
  return {
    x: Math.min(clientX, innerWidth - 200),
    y: Math.min(clientY, innerHeight - 220),
  };
}

export function getContextMenuSelectionState(
  target: Pick<InputContextTarget, "selectionStart" | "selectionEnd" | "value">,
): { hasSelection: boolean; hasValue: boolean } {
  return {
    hasSelection: target.selectionStart !== target.selectionEnd,
    hasValue: !!target.value,
  };
}

export async function executeInputEditAction(
  input: InputContextTarget,
  action: InputContextAction,
): Promise<void> {
  input.focus();
  switch (action) {
    case "cut":
      document.execCommand("cut");
      break;
    case "copy":
      document.execCommand("copy");
      break;
    case "paste": {
      try {
        const text = await navigator.clipboard.readText();
        document.execCommand("insertText", false, text);
      } catch {
        document.execCommand("paste");
      }
      break;
    }
    case "selectAll":
      input.select();
      break;
    case "clear": {
      // Fire a React-compatible change event by setting nativeInputValueSetter
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      if (nativeSetter) {
        nativeSetter.call(input, "");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      break;
    }
  }
}

export function useInputContextMenu() {
  const [inputCtxMenu, setInputCtxMenu] = useState<InputContextMenuState | null>(null);
  const inputCtxMenuRef = useRef<HTMLDivElement>(null);

  // Global right-click context menu for ALL text inputs/textareas
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      // Only intercept text-like inputs and textareas
      if (isContextMenuTargetElement(el)) {
        e.preventDefault();
        const { x, y } = computeContextMenuPosition(
          e.clientX,
          e.clientY,
          window.innerWidth,
          window.innerHeight,
        );
        setInputCtxMenu({ x, y, target: el });
      }
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // Dismiss context menu on click outside / Escape / scroll
  useEffect(() => {
    if (!inputCtxMenu) return;
    const dismiss = () => setInputCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    const onClick = (e: MouseEvent) => {
      if (inputCtxMenuRef.current && !inputCtxMenuRef.current.contains(e.target as Node)) dismiss();
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [inputCtxMenu]);

  const execCtxAction = useCallback(async (action: InputContextAction) => {
    const input = inputCtxMenu?.target;
    if (!input) return;
    await executeInputEditAction(input, action);
    setInputCtxMenu(null);
  }, [inputCtxMenu]);

  return {
    inputCtxMenu,
    inputCtxMenuRef,
    execCtxAction,
  };
}
