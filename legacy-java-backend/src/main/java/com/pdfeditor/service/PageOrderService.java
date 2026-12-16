package com.pdfeditor.service;

import com.pdfeditor.util.PageRangeUtil;
import com.pdfeditor.util.PdfBytesUtil;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.util.List;

/** Reorders, rotates or deletes pages according to a 1-based order spec, e.g. "3,1,2,4". */
@Service
public class PageOrderService {

    public byte[] reorder(byte[] pdfBytes, String orderSpec) throws IOException {
        try (PDDocument source = PdfBytesUtil.load(pdfBytes)) {
            int totalPages = source.getNumberOfPages();
            List<Integer> order = PageRangeUtil.parseOnePageNumbers(orderSpec, totalPages);
            try (PDDocument out = new PDDocument()) {
                for (int pageNumber : order) {
                    out.importPage(source.getPage(pageNumber - 1));
                }
                return PdfBytesUtil.toBytes(out);
            }
        }
    }

    public byte[] rotate(byte[] pdfBytes, String pageSpec, int degrees) throws IOException {
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            int totalPages = document.getNumberOfPages();
            List<Integer> pages = PageRangeUtil.parseOnePageNumbers(pageSpec, totalPages);
            for (int pageNumber : pages) {
                PDPage page = document.getPage(pageNumber - 1);
                int newRotation = ((page.getRotation() + degrees) % 360 + 360) % 360;
                page.setRotation(newRotation);
            }
            return PdfBytesUtil.toBytes(document);
        }
    }

    public byte[] deletePages(byte[] pdfBytes, String pageSpec) throws IOException {
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            int totalPages = document.getNumberOfPages();
            List<Integer> toDelete = PageRangeUtil.parseOnePageNumbers(pageSpec, totalPages);
            // remove highest index first so earlier indices stay valid
            toDelete.sort((a, b) -> b - a);
            for (int pageNumber : toDelete) {
                document.removePage(pageNumber - 1);
            }
            return PdfBytesUtil.toBytes(document);
        }
    }
}
