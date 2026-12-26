// How much to do to a picture without being asked. Cutting or recolouring the
// wrong thing loses content, so anything doubtful is offered, not done.

/**
 * @param found the result of findDocument
 * @param from "camera" (just photographed), "file" (picked or shared) or "page" (already in a PDF)
 * @returns crop: cut to the outline; clean: apply a scan style; offer: suggest
 * the outline; check: ask the person to confirm the corners
 */
export function decide(found, from) {
  const outline = found.confidence > 0;
  const certain = found.confidence >= 0.8 && found.open === 0 && found.paper >= 0.38;
  if (from === "camera") return { crop: outline, clean: true, offer: false, check: !outline || found.confidence < 0.8 };
  // Screenshots, earlier scans and drawings are already flat; leave them be.
  // (A page taken out of a PDF was asked to be cleaned, however it looks.)
  const crop = (found.photo || from === "page") && outline && certain;
  // Without a clear sheet in it, a picked picture is never restyled unasked:
  // no measure of "looks like paper" tells a document from a pale photo.
  const clean = from === "page" || crop;
  return { crop, clean, offer: outline && !crop, check: false };
}
