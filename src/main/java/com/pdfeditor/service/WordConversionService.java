package com.pdfeditor.service;

import com.pdfeditor.util.PdfBytesUtil;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.poi.xwpf.usermodel.BreakType;
import org.apache.poi.xwpf.usermodel.XWPFDocument;
import org.apache.poi.xwpf.usermodel.XWPFParagraph;
import org.apache.poi.xwpf.usermodel.XWPFRun;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.IOException;

/**
 * Converts a PDF to a .docx by extracting its text, page by page, and laying it out
 * as paragraphs with a page break between pages. This is a text-reflow conversion,
 * not a layout-preserving one: it will not reproduce columns, precise positioning,
 * fonts, or images - no free Java library does that reliably. For text-heavy PDFs
 * (reports, letters, articles) the result is a usable, editable Word document; for
 * forms, brochures or anything layout-heavy, expect to need manual cleanup.
 */
@Service
public class WordConversionService {

    public byte[] toDocx(byte[] pdfBytes) throws IOException {
        try (PDDocument document = PdfBytesUtil.load(pdfBytes);
             XWPFDocument docx = new XWPFDocument()) {

            int pageCount = document.getNumberOfPages();
            for (int i = 1; i <= pageCount; i++) {
                PDFTextStripper stripper = new PDFTextStripper();
                stripper.setStartPage(i);
                stripper.setEndPage(i);
                String pageText = stripper.getText(document);

                for (String paragraphText : pageText.split("\\r?\\n")) {
                    XWPFParagraph paragraph = docx.createParagraph();
                    XWPFRun run = paragraph.createRun();
                    run.setText(paragraphText);
                }
                if (i < pageCount) {
                    XWPFParagraph pageBreakParagraph = docx.createParagraph();
                    XWPFRun run = pageBreakParagraph.createRun();
                    run.addBreak(BreakType.PAGE);
                }
            }

            ByteArrayOutputStream out = new ByteArrayOutputStream();
            docx.write(out);
            return out.toByteArray();
        }
    }
}
