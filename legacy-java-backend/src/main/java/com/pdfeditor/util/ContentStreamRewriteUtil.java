package com.pdfeditor.util;

import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.cos.COSStream;
import org.apache.pdfbox.pdfwriter.ContentStreamWriter;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;

import java.io.IOException;
import java.io.OutputStream;
import java.util.List;

/** Replaces a page's content stream with a new token list (used after filtering/editing operators). */
public final class ContentStreamRewriteUtil {

    private ContentStreamRewriteUtil() {
    }

    public static void writeTokens(PDDocument document, PDPage page, List<Object> tokens) throws IOException {
        COSStream newContent = document.getDocument().createCOSStream();
        try (OutputStream out = newContent.createOutputStream()) {
            new ContentStreamWriter(out).writeTokens(tokens);
        }
        page.getCOSObject().setItem(COSName.CONTENTS, newContent);
    }
}
