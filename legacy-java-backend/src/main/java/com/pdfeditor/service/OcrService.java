package com.pdfeditor.service;

import com.pdfeditor.util.PdfBytesUtil;
import com.pdfeditor.util.TessdataLocator;
import net.sourceforge.tess4j.ITessAPI;
import net.sourceforge.tess4j.Tesseract;
import net.sourceforge.tess4j.Word;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.PDFont;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.pdfbox.pdmodel.font.Standard14Fonts;
import org.apache.pdfbox.pdmodel.graphics.state.RenderingMode;
import org.apache.pdfbox.rendering.ImageType;
import org.apache.pdfbox.rendering.PDFRenderer;
import org.apache.pdfbox.text.PDFTextStripper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.awt.image.BufferedImage;
import java.io.IOException;
import java.util.List;

/**
 * Makes scanned PDFs searchable with Tesseract OCR, and extracts plain text (OCR'd
 * where the page has no text layer, read directly where it does - more accurate and
 * much faster than re-OCRing text that's already there).
 */
@Service
public class OcrService {

    private final String tessdataPath;
    private final PDFont overlayFont = new PDType1Font(Standard14Fonts.FontName.HELVETICA);

    public OcrService(@Value("${pdfeditor.tessdata-path}") String configuredTessdataPath) {
        this.tessdataPath = TessdataLocator.resolve(configuredTessdataPath);
    }

    private Tesseract newTesseract(String language) {
        Tesseract tesseract = new Tesseract();
        tesseract.setDatapath(tessdataPath);
        tesseract.setLanguage(language == null || language.isBlank() ? "eng" : language);
        return tesseract;
    }

    /** Plain-text extraction: reads the real text layer where present, OCRs scanned pages otherwise. */
    public String extractText(byte[] pdfBytes, String language, int dpi) throws IOException {
        StringBuilder result = new StringBuilder();
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            Tesseract tesseract = newTesseract(language);
            PDFRenderer renderer = new PDFRenderer(document);
            int pageCount = document.getNumberOfPages();
            for (int i = 0; i < pageCount; i++) {
                result.append("--- Page ").append(i + 1).append(" ---\n");
                String existing = extractableText(document, i + 1);
                if (!existing.isBlank()) {
                    result.append(existing);
                } else {
                    BufferedImage image = renderer.renderImageWithDPI(i, dpi, ImageType.RGB);
                    try {
                        result.append(tesseract.doOCR(image));
                    } catch (Exception e) {
                        result.append("[OCR failed for this page: ").append(e.getMessage()).append("]");
                    }
                }
                result.append("\n\n");
            }
        }
        return result.toString();
    }

    /** Overlays an invisible, selectable text layer onto pages that have none (i.e. scanned/image pages). */
    public byte[] makeSearchable(byte[] pdfBytes, String language, int dpi, float minConfidence) throws IOException {
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            Tesseract tesseract = newTesseract(language);
            PDFRenderer renderer = new PDFRenderer(document);
            int pageCount = document.getNumberOfPages();
            for (int i = 0; i < pageCount; i++) {
                if (!extractableText(document, i + 1).isBlank()) {
                    continue; // already has real text; leave it alone
                }
                PDPage page = document.getPage(i);
                BufferedImage image = renderer.renderImageWithDPI(i, dpi, ImageType.RGB);
                List<Word> words = tesseract.getWords(image, ITessAPI.TessPageIteratorLevel.RIL_WORD);
                overlayWords(document, page, words, dpi, minConfidence);
            }
            return PdfBytesUtil.toBytes(document);
        }
    }

    private String extractableText(PDDocument document, int pageNumber) throws IOException {
        PDFTextStripper stripper = new PDFTextStripper();
        stripper.setStartPage(pageNumber);
        stripper.setEndPage(pageNumber);
        return stripper.getText(document).trim();
    }

    private void overlayWords(PDDocument document, PDPage page, List<Word> words, int dpi, float minConfidence)
            throws IOException {
        if (words.isEmpty()) {
            return;
        }
        PDRectangle mediaBox = page.getMediaBox();
        float pageHeightPts = mediaBox.getHeight();
        float pxToPt = 72f / dpi;

        try (PDPageContentStream cs = new PDPageContentStream(document, page,
                PDPageContentStream.AppendMode.APPEND, true, true)) {
            cs.setRenderingMode(RenderingMode.NEITHER); // invisible: selectable/searchable, not drawn
            for (Word word : words) {
                String text = word.getText() == null ? "" : word.getText().trim();
                if (text.isEmpty() || word.getConfidence() < minConfidence) {
                    continue;
                }
                java.awt.Rectangle box = word.getBoundingBox();
                float widthPt = box.width * pxToPt;
                float heightPt = box.height * pxToPt;
                float xPt = box.x * pxToPt;
                float baselineYPt = pageHeightPts - (box.y + box.height) * pxToPt;
                float fontSize = Math.max(1f, heightPt * 0.85f);

                float naturalWidth;
                try {
                    naturalWidth = overlayFont.getStringWidth(text) / 1000f * fontSize;
                } catch (IllegalArgumentException | IOException e) {
                    continue; // font can't represent this word (e.g. unsupported characters)
                }
                if (naturalWidth <= 0) {
                    continue;
                }
                float horizontalScalePercent = Math.min(500f, Math.max(1f, (widthPt / naturalWidth) * 100f));

                try {
                    cs.beginText();
                    cs.setFont(overlayFont, fontSize);
                    cs.setHorizontalScaling(horizontalScalePercent);
                    cs.newLineAtOffset(xPt, baselineYPt);
                    cs.showText(text);
                    cs.endText();
                } catch (IllegalArgumentException e) {
                    cs.endText();
                }
            }
        }
    }
}
