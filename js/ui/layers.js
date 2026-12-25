// Every overlay (sheet, page editor, dialog) is a layer, mirrored in browser
// history so the phone's Back button closes the top one instead of leaving.
const stack = [];
let depth = 0;
let travelling = false;

history.replaceState({ folio: 0 }, "");

function sync() {
  if (travelling) return;
  while (depth < stack.length) history.pushState({ folio: ++depth }, "");
  if (stack.length < depth) {
    travelling = true;
    history.go(stack.length - depth);
  }
}

addEventListener("popstate", (e) => {
  depth = e.state?.folio || 0;
  if (travelling) { travelling = false; sync(); return; }
  while (stack.length > depth) stack.pop().onClose();
});

/** @returns close() — removes the layer (running onClose) whether or not it is on top. */
export function pushLayer(onClose) {
  const layer = { onClose };
  stack.push(layer);
  sync();
  return () => {
    const i = stack.indexOf(layer);
    if (i === -1) return;
    const removed = stack.splice(i);
    removed.reverse().forEach((l) => l.onClose());
    sync();
  };
}

export const topLayerCount = () => stack.length;
