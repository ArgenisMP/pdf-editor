package com.pdfeditor.service;

import com.pdfeditor.util.PdfBytesUtil;
import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVPrinter;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.pdfbox.text.TextPosition;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.StringWriter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Extracts tables from a PDF by clustering text positions into rows (by Y) and then
 * cells (by horizontal gaps), the way most free "no ML" table extractors work. It has
 * no notion of ruling lines or merged cells, so it does best on simple, gridded tables
 * with clear whitespace between columns - a hand-drawn or densely-packed table may not
 * split cleanly. Returns one table (list of rows of cells) per detected row-cluster group.
 */
@Service
public class TableExtractionService {

    private static final float ROW_TOLERANCE_PT = 3.0f;
    private static final float COLUMN_GAP_FACTOR = 2.2f;

    public List<List<List<String>>> extractTablesByPage(byte[] pdfBytes, List<Integer> pageNumbers) throws IOException {
        List<List<List<String>>> perPage = new ArrayList<>();
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            for (int pageNumber : pageNumbers) {
                perPage.add(extractPage(document, pageNumber));
            }
        }
        return perPage;
    }

    private List<List<String>> extractPage(PDDocument document, int pageNumber) throws IOException {
        List<TextPosition> positions = new ArrayList<>();
        PDFTextStripper collector = new PDFTextStripper() {
            @Override
            protected void processTextPosition(TextPosition text) {
                positions.add(text);
                super.processTextPosition(text);
            }
        };
        collector.setStartPage(pageNumber);
        collector.setEndPage(pageNumber);
        collector.getText(document); // drives processTextPosition for every glyph on the page

        return positionsToRows(positions);
    }

    private List<List<String>> positionsToRows(List<TextPosition> positions) {
        List<List<String>> rows = new ArrayList<>();
        if (positions.isEmpty()) {
            return rows;
        }
        positions.sort(Comparator.comparing(TextPosition::getY).thenComparing(TextPosition::getX));

        List<List<TextPosition>> rowGroups = new ArrayList<>();
        List<TextPosition> currentRow = new ArrayList<>();
        float currentRowY = positions.get(0).getY();
        for (TextPosition p : positions) {
            if (!currentRow.isEmpty() && Math.abs(p.getY() - currentRowY) > ROW_TOLERANCE_PT) {
                rowGroups.add(currentRow);
                currentRow = new ArrayList<>();
            }
            currentRow.add(p);
            currentRowY = p.getY();
        }
        if (!currentRow.isEmpty()) {
            rowGroups.add(currentRow);
        }

        for (List<TextPosition> rowChars : rowGroups) {
            rowChars.sort(Comparator.comparing(TextPosition::getX));
            rows.add(rowCharsToCells(rowChars));
        }
        return rows;
    }

    private List<String> rowCharsToCells(List<TextPosition> rowChars) {
        List<String> cells = new ArrayList<>();
        StringBuilder currentCell = new StringBuilder();
        float lastEndX = Float.NaN;
        float averageCharWidth = (float) rowChars.stream().mapToDouble(TextPosition::getWidth).average().orElse(5.0);

        for (TextPosition p : rowChars) {
            if (!Float.isNaN(lastEndX)) {
                float gap = p.getX() - lastEndX;
                if (gap > COLUMN_GAP_FACTOR * Math.max(averageCharWidth, p.getWidthOfSpace())) {
                    cells.add(currentCell.toString().trim());
                    currentCell = new StringBuilder();
                } else if (gap > p.getWidthOfSpace() * 0.6f) {
                    currentCell.append(' ');
                }
            }
            currentCell.append(p.getUnicode());
            lastEndX = p.getEndX();
        }
        if (currentCell.length() > 0) {
            cells.add(currentCell.toString().trim());
        }
        return cells;
    }

    public byte[] toCsv(List<List<String>> table) throws IOException {
        StringWriter writer = new StringWriter();
        try (CSVPrinter printer = new CSVPrinter(writer, CSVFormat.DEFAULT)) {
            for (List<String> row : table) {
                printer.printRecord(row);
            }
        }
        return writer.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
    }

    public byte[] toXlsx(List<List<List<String>>> tablesByPage) throws IOException {
        try (XSSFWorkbook workbook = new XSSFWorkbook()) {
            int pageIndex = 1;
            for (List<List<String>> table : tablesByPage) {
                if (table.isEmpty()) {
                    continue;
                }
                Sheet sheet = workbook.createSheet("Page " + pageIndex);
                for (int r = 0; r < table.size(); r++) {
                    Row row = sheet.createRow(r);
                    List<String> cells = table.get(r);
                    for (int c = 0; c < cells.size(); c++) {
                        row.createCell(c).setCellValue(cells.get(c));
                    }
                }
                pageIndex++;
            }
            if (workbook.getNumberOfSheets() == 0) {
                workbook.createSheet("No tables found");
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            workbook.write(out);
            return out.toByteArray();
        }
    }
}
