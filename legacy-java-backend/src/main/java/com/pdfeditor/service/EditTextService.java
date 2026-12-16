package com.pdfeditor.service;

import com.pdfeditor.util.ContentStreamRewriteUtil;
import com.pdfeditor.util.PageRangeUtil;
import com.pdfeditor.util.PdfBytesUtil;
import org.apache.pdfbox.contentstream.operator.Operator;
import org.apache.pdfbox.contentstream.operator.OperatorName;
import org.apache.pdfbox.cos.COSArray;
import org.apache.pdfbox.cos.COSBase;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.cos.COSString;
import org.apache.pdfbox.pdfparser.PDFStreamParser;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDResources;
import org.apache.pdfbox.pdmodel.font.PDFont;
import org.springframework.stereotype.Service;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.List;

/**
 * Finds a piece of literal text in a PDF and replaces it, in place, by rewriting the
 * Tj/TJ/'/" string operands of the page's content stream, re-encoded with the same font.
 *
 * Limitations (inherent to editing PDFs without a layout engine, same as most free
 * PDF editors): only text that a single string operator shows, in one piece, can be
 * matched - text split across several kerned fragments of a TJ array may not be found
 * as a whole, and a replacement that needs a glyph the embedded font subset lacks is
 * skipped. The result reports how many occurrences were changed vs. skipped.
 */
@Service
public class EditTextService {

    public record Result(byte[] pdfBytes, int replaced, int skipped) {
    }

    public Result replace(byte[] pdfBytes, String pageSpec, String find, String replace, boolean caseSensitive)
            throws IOException {
        if (find == null || find.isEmpty()) {
            throw new IllegalArgumentException("The text to find must not be empty.");
        }
        int[] counts = {0, 0}; // replaced, skipped
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            int totalPages = document.getNumberOfPages();
            List<Integer> pages = PageRangeUtil.parseOnePageNumbers(pageSpec, totalPages);
            for (int pageNumber : pages) {
                PDPage page = document.getPage(pageNumber - 1);
                processPage(document, page, find, replace, caseSensitive, counts);
            }
            return new Result(PdfBytesUtil.toBytes(document), counts[0], counts[1]);
        }
    }

    private void processPage(PDDocument document, PDPage page, String find, String replace,
                              boolean caseSensitive, int[] counts) throws IOException {
        PDResources resources = page.getResources();
        List<Object> tokens = new PDFStreamParser(page).parse();
        PDFont currentFont = null;

        for (int i = 0; i < tokens.size(); i++) {
            Object token = tokens.get(i);
            if (!(token instanceof Operator operator)) {
                continue;
            }
            String name = operator.getName();

            if (OperatorName.SET_FONT_AND_SIZE.equals(name) && i >= 2 && resources != null) {
                if (tokens.get(i - 2) instanceof COSName fontName) {
                    try {
                        currentFont = resources.getFont(fontName);
                    } catch (IOException ignored) {
                        currentFont = null;
                    }
                }
                continue;
            }

            if (currentFont == null) {
                continue;
            }

            if (isSingleStringShowOp(name) && i >= 1 && tokens.get(i - 1) instanceof COSString cosString) {
                COSString updated = tryReplaceInString(cosString, currentFont, find, replace, caseSensitive, counts);
                if (updated != null) {
                    tokens.set(i - 1, updated);
                }
            } else if (OperatorName.SHOW_TEXT_ADJUSTED.equals(name) && i >= 1 && tokens.get(i - 1) instanceof COSArray array) {
                for (int j = 0; j < array.size(); j++) {
                    COSBase element = array.get(j);
                    if (element instanceof COSString cosString) {
                        COSString updated = tryReplaceInString(cosString, currentFont, find, replace, caseSensitive, counts);
                        if (updated != null) {
                            array.set(j, updated);
                        }
                    }
                }
            }
        }
        ContentStreamRewriteUtil.writeTokens(document, page, tokens);
    }

    private boolean isSingleStringShowOp(String name) {
        return OperatorName.SHOW_TEXT.equals(name)
                || OperatorName.SHOW_TEXT_LINE.equals(name)
                || OperatorName.SHOW_TEXT_LINE_AND_SPACE.equals(name);
    }

    /** @return a replacement COSString if a match was found and re-encoded, otherwise null (nothing to change). */
    private COSString tryReplaceInString(COSString cosString, PDFont font, String find, String replace,
                                          boolean caseSensitive, int[] counts) throws IOException {
        String decoded = decode(cosString, font);
        String haystack = caseSensitive ? decoded : decoded.toLowerCase();
        String needle = caseSensitive ? find : find.toLowerCase();
        if (!haystack.contains(needle)) {
            return null;
        }
        String newDecoded = caseSensitive ? decoded.replace(find, replace)
                : replaceIgnoreCase(decoded, find, replace);
        try {
            byte[] encoded = font.encode(newDecoded);
            counts[0]++;
            return new COSString(encoded);
        } catch (IllegalArgumentException | IOException e) {
            counts[1]++;
            return null;
        }
    }

    private String replaceIgnoreCase(String source, String find, String replace) {
        StringBuilder sb = new StringBuilder();
        String sourceLower = source.toLowerCase();
        String findLower = find.toLowerCase();
        int i = 0;
        while (i < source.length()) {
            if (sourceLower.startsWith(findLower, i)) {
                sb.append(replace);
                i += find.length();
            } else {
                sb.append(source.charAt(i));
                i++;
            }
        }
        return sb.toString();
    }

    private String decode(COSString cosString, PDFont font) throws IOException {
        StringBuilder sb = new StringBuilder();
        try (ByteArrayInputStream in = new ByteArrayInputStream(cosString.getBytes())) {
            while (in.available() > 0) {
                int code = font.readCode(in);
                String unicode = font.toUnicode(code);
                sb.append(unicode != null ? unicode : "");
            }
        }
        return sb.toString();
    }
}
