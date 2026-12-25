// Find & replace across pages, removing the old text from the file.
import { PDFLib, openPdfJs } from "./pdf.js";
import { analyzePage, findText, describeRange, addToRemoval, removeGlyphs } from "./textops.js";
import { fontCache, drawReplacement } from "./draw.js";

const { rgb, pushGraphicsState, popGraphicsState, concatTransformationMatrix } = PDFLib;

export async function findAndReplace(model, uids, find, replacement, { caseSensitive = false, progress } = {}) {
  const doc = await model.materialize(uids);
  const pdfjs = await openPdfJs(await doc.save());
  const fonts = fontCache(doc);
  let replaced = 0, covered = 0;
  for (let i = 0; i < pdfjs.numPages; i++) {
    progress?.(i / pdfjs.numPages);
    const analysis = await analyzePage(await pdfjs.getPage(i + 1));
    const matches = findText(analysis, find, caseSensitive)
      .map((m) => m.parts.map((part) => describeRange(analysis, part)).filter(Boolean))
      .filter((infos) => infos.length);
    if (!matches.length) continue;
    const removal = new Map();
    matches.flat().forEach((info) => addToRemoval(removal, info.refs));
    const removed = removeGlyphs(doc, i, analysis, removal);
    const page = doc.getPage(i);
    for (const infos of matches) {
      if (!removed) {
        covered++;
        for (const info of infos) {
          const [dx, dy] = info.dir, [ux, uy] = info.up;
          page.pushOperators(pushGraphicsState(), concatTransformationMatrix(dx, dy, ux, uy, info.start[0], info.start[1]));
          page.drawRectangle({ x: -0.5, y: -info.size * 0.25, width: info.width + 1, height: info.size * 1.1, color: rgb(1, 1, 1) });
          page.pushOperators(popGraphicsState());
        }
      }
      await drawReplacement(doc, page, fonts, infos[0], replacement);
      replaced++;
    }
  }
  pdfjs.loadingTask.destroy();
  if (replaced) await model.replacePages(uids, doc);
  return { replaced, covered };
}
