import { KEEPS_PAGE_LOADED_GLOBAL, TEXT_FIELD_SELECTOR } from "./GuestProtocol.ts";

const TOGGLE_SELECTOR = `input[type="checkbox"], input[type="radio"]`;
const CHOICE_SELECTOR = `select, input[type="range"], input[type="color"]`;

const contentOf = (field: HTMLElement) =>
  field.matches(TOGGLE_SELECTOR)
    ? String((field as HTMLInputElement).checked)
    : ("value" in field ? String(field.value) : (field.textContent ?? "")).trim();

const playsMedia = () =>
  [...document.querySelectorAll<HTMLMediaElement>("video, audio")].some(
    (media) =>
      !media.paused &&
      !media.ended &&
      (media.srcObject !== null || (!media.muted && media.volume > 0)),
  );

/** Asks the page's own unsaved-changes guard, which Chromium heeds only after a person used the page. */
const guardsUnload = () => {
  if (!navigator.userActivation.hasBeenActive) return false;
  const event = document.createEvent("BeforeUnloadEvent") as BeforeUnloadEvent;
  event.initEvent("beforeunload", false, true);
  window.dispatchEvent(event);
  return event.defaultPrevented || event.returnValue !== "";
};

/** Reports whether unloading the page would lose something its saved history cannot bring back. */
export function installUnloadGuard(): void {
  /** Fields a person edited, with what each held before; null when that is unknown. */
  const edited = new Map<HTMLElement, string | null>();
  const holdsEdit = ([field, before]: [HTMLElement, string | null]) =>
    field.isConnected && contentOf(field) !== before;
  const recordEdit = (event: Event) => {
    const field = event.composedPath()[0];
    if (!event.isTrusted || !(field instanceof HTMLElement) || edited.has(field)) return;
    for (const entry of edited) if (!holdsEdit(entry)) edited.delete(entry[0]);
    if (field.matches(TOGGLE_SELECTOR)) {
      // A toggle reports only after it changed.
      edited.set(field, String(!(field as HTMLInputElement).checked));
    } else if (field.matches(CHOICE_SELECTOR)) edited.set(field, null);
    else if (field.isContentEditable || field.matches(TEXT_FIELD_SELECTOR)) {
      edited.set(field, event.type === "beforeinput" ? contentOf(field) : "");
    }
  };
  window.addEventListener("beforeinput", recordEdit, true);
  window.addEventListener("input", recordEdit, true);
  Object.assign(globalThis, {
    [KEEPS_PAGE_LOADED_GLOBAL]: () => [...edited].some(holdsEdit) || playsMedia() || guardsUnload(),
  });
}
