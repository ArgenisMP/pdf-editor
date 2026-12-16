package com.pdfeditor.service;

import com.pdfeditor.util.PdfBytesUtil;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Splits a PDF into several output documents. A spec groups pages with "|" and
 * page lists within a group with commas/ranges, e.g. "1-2|3,4|5-end" produces three files.
 * With no spec, every page becomes its own file.
 */
@Service
public class SplitService {

    /** @return output file name -> PDF bytes, in order. */
    public Map<String, byte[]> split(byte[] pdfBytes, String pageSpec, String baseName) throws IOException {
        Map<String, byte[]> results = new LinkedHashMap<>();
        try (PDDocument source = PdfBytesUtil.load(pdfBytes)) {
            int totalPages = source.getNumberOfPages();
            List<List<Integer>> groups = com.pdfeditor.util.PageRangeUtil.parseGroups(normalizeEnd(pageSpec, totalPages), totalPages);

            int fileIndex = 1;
            for (List<Integer> group : groups) {
                try (PDDocument out = new PDDocument()) {
                    for (int pageNumber : group) {
                        out.importPage(source.getPage(pageNumber - 1));
                    }
                    String name = baseName + "_part" + fileIndex + ".pdf";
                    results.put(name, PdfBytesUtil.toBytes(out));
                }
                fileIndex++;
            }
        }
        return results;
    }

    private String normalizeEnd(String spec, int totalPages) {
        if (spec == null) {
            return null;
        }
        return spec.replace("end", String.valueOf(totalPages)).replace("END", String.valueOf(totalPages));
    }

    /** Merges several uploaded PDFs, in the given order, into one document. */
    public byte[] merge(List<byte[]> pdfs) throws IOException {
        try (PDDocument result = new PDDocument()) {
            for (byte[] pdfBytes : pdfs) {
                try (PDDocument doc = PdfBytesUtil.load(pdfBytes)) {
                    for (org.apache.pdfbox.pdmodel.PDPage page : doc.getPages()) {
                        result.importPage(page);
                    }
                }
            }
            return PdfBytesUtil.toBytes(result);
        }
    }
}
