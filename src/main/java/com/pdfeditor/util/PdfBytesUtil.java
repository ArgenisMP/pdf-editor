package com.pdfeditor.util;

import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDDocument;

import java.io.ByteArrayOutputStream;
import java.io.IOException;

public final class PdfBytesUtil {

    private PdfBytesUtil() {
    }

    public static PDDocument load(byte[] pdfBytes) throws IOException {
        return Loader.loadPDF(pdfBytes);
    }

    public static byte[] toBytes(PDDocument document) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        document.save(out);
        return out.toByteArray();
    }
}
