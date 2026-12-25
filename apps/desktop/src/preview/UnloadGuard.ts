import { KEEPS_PAGE_LOADED_GLOBAL, TEXT_FIELD_SELECTOR } from "./GuestProtocol.ts";

const CHOICE_FIELD_SELECTOR = `select, ${["checkbox", "radio", "range", "color"]
  .map((type) => `input[type="${type}"]`)
  .join(", ")}`;

const holdsText = (field: HTMLElement) =>
  field.isConnected &&
  ("value" in field ? String(field.value) : (field.textContent ?? "")).trim() !== "";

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
  /** Fields a person edited, and whether each counts while empty: a choice, or text they cleared. */
  const edited = new Map<HTMLElement, boolean>();
  const holdsEdit = ([field, countsEmpty]: [HTMLElement, boolean]) =>
    countsEmpty ? field.isConnected : holdsText(field);
  const recordEdit = (event: Event) => {
    const field = event.composedPath()[0];
    if (!event.isTrusted || !(field instanceof HTMLElement)) return;
    for (const entry of edited) if (!holdsEdit(entry)) edited.delete(entry[0]);
    if (edited.has(field)) return;
    if (field.matches(CHOICE_FIELD_SELECTOR)) edited.set(field, true);
    else if (field.isContentEditable || field.matches(TEXT_FIELD_SELECTOR)) {
      // Before the first edit, any text is the page's own.
      edited.set(field, event.type === "beforeinput" && holdsText(field));
    }
  };
  window.addEventListener("beforeinput", recordEdit, true);
  window.addEventListener("input", recordEdit, true);
  Object.assign(globalThis, {
    [KEEPS_PAGE_LOADED_GLOBAL]: () => [...edited].some(holdsEdit) || playsMedia() || guardsUnload(),
  });
}
