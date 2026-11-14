/**
 * Did focus leave an open inline editor, or is it still the author's?
 *
 * The editors in EventEditor commit and close on `focusout`, which is only
 * safe if "focus moved somewhere else in the page" can be told apart from
 * "focus moved around inside me". Containment answers that for most moves,
 * but not for the one that closed the media panel out from under the upload
 * dropzone: pressing a part of the editor that can't take focus — the
 * dropzone's label, a static hint — blurs whatever was focused, and the
 * browser hands focus to the nearest focusable *ancestor*, the editor's own
 * scroll container. That ancestor is outside the panel by containment and
 * inside it by every other measure.
 *
 * The pointer settles it. The caller tracks whether the last pointerdown
 * landed inside the editor (cleared by a capture-phase listener at the
 * document, set again by the editor's own bubbling handler), which says
 * whether this fallback came from pressing the editor or from pressing the
 * container around it.
 */
export function focusLeftContainer(
  container: HTMLElement,
  next: Node | null,
  pointerDownInside: boolean,
): boolean {
  // Focus landed somewhere concrete — Tab, or a click on another control.
  if (next) {
    if (container.contains(next)) return false;
    if (next.contains(container)) return !pointerDownInside;
    return true;
  }
  // Focus went nowhere. Trust the last pointerdown instead.
  return !pointerDownInside;
}

/**
 * Is the author typing inside `container` right now?
 *
 * The question a resync has to ask before overwriting fields with the
 * document's version of them — docs/phase2-plan.md [P31]. A collaborator's
 * edit arrives as a whole-slide refresh, and without this it clears the box
 * the author's cursor is sitting in.
 *
 * Deliberately a point-in-time question rather than something tracked through
 * focus events: moving between two fields fires `focusout` then `focusin`, and
 * anything listening has to tell that shuffle apart from actually leaving.
 * `focusLeftContainer` above exists for the cases that genuinely need the
 * event; this is not one.
 *
 * "Typing" means a control that holds unsubmitted text. A focused *button*
 * does not count — the author is about to press something, not mid-word, and
 * refusing to refresh then would strand the panel until they clicked away.
 */
export function isAuthorTyping(
  container: HTMLElement | null | undefined,
  active: Element | null,
): boolean {
  if (!container || !active || !container.contains(active)) return false;
  const tag = active.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return active instanceof HTMLElement && active.isContentEditable;
}
