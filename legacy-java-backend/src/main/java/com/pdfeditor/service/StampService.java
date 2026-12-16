package com.pdfeditor.service;

import com.pdfeditor.util.PdfBytesUtil;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.PDFont;
import org.apache.pdfbox.pdmodel.font.Standard14Fonts;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.apache.pdfbox.pdmodel.graphics.image.LosslessFactory;
import org.springframework.stereotype.Service;

import javax.imageio.ImageIO;
import java.awt.Color;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;

/**
 * Stamps text or an image onto a page at a given position. Backs the "Add text",
 * "Add image" and "Sign" (visual-stamp) tools, which all boil down to drawing
 * something at an (x, y) position in PDF points (origin at the page's bottom-left).
 */
@Service
public class StampService {

    public byte[] addText(byte[] pdfBytes, int pageNumber, float x, float y, String text,
                           float fontSize, String colorHex, boolean bold, boolean italic) throws IOException {
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            PDPage page = resolvePage(document, pageNumber);
            PDFont font = standardFont(bold, italic);
            Color color = parseColor(colorHex);
            try (PDPageContentStream cs = new PDPageContentStream(document, page,
                    PDPageContentStream.AppendMode.APPEND, true, true)) {
                cs.beginText();
                cs.setFont(font, fontSize);
                cs.setNonStrokingColor(color);
                cs.newLineAtOffset(x, y);
                for (String line : text.split("\n", -1)) {
                    cs.showText(sanitizeForStandardFont(line));
                    cs.newLineAtOffset(0, -(fontSize * 1.2f));
                }
                cs.endText();
            }
            return PdfBytesUtil.toBytes(document);
        }
    }

    public byte[] addImage(byte[] pdfBytes, int pageNumber, float x, float y, Float width, Float height,
                            byte[] imageBytes) throws IOException {
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            PDPage page = resolvePage(document, pageNumber);
            BufferedImage buffered = ImageIO.read(new ByteArrayInputStream(imageBytes));
            if (buffered == null) {
                throw new IllegalArgumentException("Unsupported or corrupt image file.");
            }
            PDImageXObject image = LosslessFactory.createFromImage(document, buffered);
            float w = width != null ? width : image.getWidth();
            float h = height != null ? height : image.getHeight();
            try (PDPageContentStream cs = new PDPageContentStream(document, page,
                    PDPageContentStream.AppendMode.APPEND, true, true)) {
                cs.drawImage(image, x, y, w, h);
            }
            return PdfBytesUtil.toBytes(document);
        }
    }

    /** "Sign" as a visual stamp: either a drawn/uploaded signature image, or a typed name rendered in an italic font. */
    public byte[] signWithImage(byte[] pdfBytes, int pageNumber, float x, float y, float width, float height,
                                 byte[] signatureImageBytes) throws IOException {
        return addImage(pdfBytes, pageNumber, x, y, width, height, signatureImageBytes);
    }

    public byte[] signWithTypedName(byte[] pdfBytes, int pageNumber, float x, float y, String name,
                                     float fontSize) throws IOException {
        return addText(pdfBytes, pageNumber, x, y, name, fontSize, "#1a1a8c", false, true);
    }

    private PDFont standardFont(boolean bold, boolean italic) {
        Standard14Fonts.FontName fontName;
        if (bold && italic) {
            fontName = Standard14Fonts.FontName.HELVETICA_BOLD_OBLIQUE;
        } else if (bold) {
            fontName = Standard14Fonts.FontName.HELVETICA_BOLD;
        } else if (italic) {
            fontName = Standard14Fonts.FontName.HELVETICA_OBLIQUE;
        } else {
            fontName = Standard14Fonts.FontName.HELVETICA;
        }
        return new PDType1Font(fontName);
    }

    /** The standard 14 fonts only support WinAnsi-ish characters; strip anything they can't encode. */
    private String sanitizeForStandardFont(String text) {
        StringBuilder sb = new StringBuilder();
        for (char c : text.toCharArray()) {
            sb.append(c < 256 ? c : '?');
        }
        return sb.toString();
    }

    private Color parseColor(String colorHex) {
        if (colorHex == null || colorHex.isBlank()) {
            return Color.BLACK;
        }
        String hex = colorHex.startsWith("#") ? colorHex.substring(1) : colorHex;
        return new Color(Integer.parseInt(hex, 16));
    }

    private PDPage resolvePage(PDDocument document, int pageNumber) {
        if (pageNumber < 1 || pageNumber > document.getNumberOfPages()) {
            throw new IllegalArgumentException("Page " + pageNumber + " is out of range 1-" + document.getNumberOfPages());
        }
        return document.getPage(pageNumber - 1);
    }

    public static float pageHeight(PDPage page) {
        PDRectangle box = page.getMediaBox();
        return box.getHeight();
    }
}
