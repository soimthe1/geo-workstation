/**
 * DEPRECATED — this module is dead code and is safe to delete.
 *
 * Search moved out of a modal and into the application header. The modal was reached from a
 * button that was the eighth item in a horizontally-scrolling toolbar, so on a narrow window it
 * scrolled out of sight entirely — and a magnifying glass says nothing about what can be
 * searched, where a placeholder says it in one line before anybody clicks anything.
 *
 * Its behaviour now lives in `components/search/SearchBox.tsx` (the control) and
 * `components/search/searchModel.ts` (what a query turns into, which is now unit-tested).
 *
 * The file is retained only because the assistant that made this change could not delete files on
 * the workstation. Nothing imports it. Delete it at your convenience.
 *
 * @see ../search/SearchBox.tsx
 */
export {};
