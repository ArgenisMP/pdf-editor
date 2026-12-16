package com.pdfeditor.controller;

import com.pdfeditor.service.*;
import com.pdfeditor.util.FileResponseUtil;
import com.pdfeditor.util.NameUtil;
import com.pdfeditor.util.PageRangeUtil;
import com.pdfeditor.util.ZipUtil;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/pdf")
public class PdfToolsController {

    private final SplitService splitService;
    private final PageOrderService pageOrderService;
    private final StampService stampService;
    private final WatermarkRemovalService watermarkRemovalService;
    private final EditTextService editTextService;
    private final OcrService ocrService;
    private final ImageExtractionService imageExtractionService;
    private final TableExtractionService tableExtractionService;
    private final JpgConversionService jpgConversionService;
    private final WordConversionService wordConversionService;

    public PdfToolsController(SplitService splitService, PageOrderService pageOrderService,
                               StampService stampService, WatermarkRemovalService watermarkRemovalService,
                               EditTextService editTextService, OcrService ocrService,
                               ImageExtractionService imageExtractionService,
                               TableExtractionService tableExtractionService,
                               JpgConversionService jpgConversionService,
                               WordConversionService wordConversionService) {
        this.splitService = splitService;
        this.pageOrderService = pageOrderService;
        this.stampService = stampService;
        this.watermarkRemovalService = watermarkRemovalService;
        this.editTextService = editTextService;
        this.ocrService = ocrService;
        this.imageExtractionService = imageExtractionService;
        this.tableExtractionService = tableExtractionService;
        this.jpgConversionService = jpgConversionService;
        this.wordConversionService = wordConversionService;
    }

    @PostMapping("/info")
    public ResponseEntity<Map<String, Object>> info(@RequestParam("file") MultipartFile file) throws IOException {
        try (PDDocument document = Loader.loadPDF(file.getBytes())) {
            Map<String, Object> info = new LinkedHashMap<>();
            info.put("pageCount", document.getNumberOfPages());
            List<Map<String, Object>> pages = new ArrayList<>();
            for (int i = 0; i < document.getNumberOfPages(); i++) {
                var box = document.getPage(i).getMediaBox();
                pages.add(Map.of("width", box.getWidth(), "height", box.getHeight(),
                        "rotation", document.getPage(i).getRotation()));
            }
            info.put("pages", pages);
            return ResponseEntity.ok(info);
        }
    }

    // ---------------- Split / Merge / Reorder / Rotate / Delete ----------------

    @PostMapping("/split")
    public ResponseEntity<byte[]> split(@RequestParam("file") MultipartFile file,
                                         @RequestParam(value = "pageSpec", required = false) String pageSpec)
            throws IOException {
        String baseName = NameUtil.baseName(file.getOriginalFilename());
        Map<String, byte[]> parts = splitService.split(file.getBytes(), pageSpec, baseName);
        if (parts.size() == 1) {
            Map.Entry<String, byte[]> only = parts.entrySet().iterator().next();
            return FileResponseUtil.file(only.getValue(), only.getKey(), FileResponseUtil.PDF);
        }
        return FileResponseUtil.file(ZipUtil.zip(parts), baseName + "_split.zip", FileResponseUtil.ZIP);
    }

    @PostMapping("/merge")
    public ResponseEntity<byte[]> merge(@RequestParam("files") List<MultipartFile> files) throws IOException {
        List<byte[]> pdfBytes = new ArrayList<>();
        for (MultipartFile f : files) {
            pdfBytes.add(f.getBytes());
        }
        byte[] result = splitService.merge(pdfBytes);
        return FileResponseUtil.file(result, "merged.pdf", FileResponseUtil.PDF);
    }

    @PostMapping("/reorder")
    public ResponseEntity<byte[]> reorder(@RequestParam("file") MultipartFile file,
                                           @RequestParam("order") String order) throws IOException {
        byte[] result = pageOrderService.reorder(file.getBytes(), order);
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + "_reordered.pdf",
                FileResponseUtil.PDF);
    }

    @PostMapping("/rotate")
    public ResponseEntity<byte[]> rotate(@RequestParam("file") MultipartFile file,
                                          @RequestParam(value = "pageSpec", required = false) String pageSpec,
                                          @RequestParam("degrees") int degrees) throws IOException {
        byte[] result = pageOrderService.rotate(file.getBytes(), pageSpec, degrees);
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + "_rotated.pdf",
                FileResponseUtil.PDF);
    }

    @PostMapping("/delete-pages")
    public ResponseEntity<byte[]> deletePages(@RequestParam("file") MultipartFile file,
                                               @RequestParam("pageSpec") String pageSpec) throws IOException {
        byte[] result = pageOrderService.deletePages(file.getBytes(), pageSpec);
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + "_edited.pdf",
                FileResponseUtil.PDF);
    }

    // ---------------- Sign / Add text / Add image ----------------

    @PostMapping("/sign/image")
    public ResponseEntity<byte[]> signWithImage(@RequestParam("file") MultipartFile file,
                                                 @RequestParam("page") int page,
                                                 @RequestParam("x") float x,
                                                 @RequestParam("y") float y,
                                                 @RequestParam("width") float width,
                                                 @RequestParam("height") float height,
                                                 @RequestParam("signature") MultipartFile signature) throws IOException {
        byte[] result = stampService.signWithImage(file.getBytes(), page, x, y, width, height, signature.getBytes());
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + "_signed.pdf",
                FileResponseUtil.PDF);
    }

    @PostMapping("/sign/text")
    public ResponseEntity<byte[]> signWithTypedName(@RequestParam("file") MultipartFile file,
                                                      @RequestParam("page") int page,
                                                      @RequestParam("x") float x,
                                                      @RequestParam("y") float y,
                                                      @RequestParam("name") String name,
                                                      @RequestParam(value = "fontSize", defaultValue = "24") float fontSize)
            throws IOException {
        byte[] result = stampService.signWithTypedName(file.getBytes(), page, x, y, name, fontSize);
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + "_signed.pdf",
                FileResponseUtil.PDF);
    }

    @PostMapping("/add-text")
    public ResponseEntity<byte[]> addText(@RequestParam("file") MultipartFile file,
                                           @RequestParam("page") int page,
                                           @RequestParam("x") float x,
                                           @RequestParam("y") float y,
                                           @RequestParam("text") String text,
                                           @RequestParam(value = "fontSize", defaultValue = "12") float fontSize,
                                           @RequestParam(value = "color", defaultValue = "#000000") String color,
                                           @RequestParam(value = "bold", defaultValue = "false") boolean bold,
                                           @RequestParam(value = "italic", defaultValue = "false") boolean italic)
            throws IOException {
        byte[] result = stampService.addText(file.getBytes(), page, x, y, text, fontSize, color, bold, italic);
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + "_edited.pdf",
                FileResponseUtil.PDF);
    }

    @PostMapping("/add-image")
    public ResponseEntity<byte[]> addImage(@RequestParam("file") MultipartFile file,
                                            @RequestParam("page") int page,
                                            @RequestParam("x") float x,
                                            @RequestParam("y") float y,
                                            @RequestParam(value = "width", required = false) Float width,
                                            @RequestParam(value = "height", required = false) Float height,
                                            @RequestParam("image") MultipartFile image) throws IOException {
        byte[] result = stampService.addImage(file.getBytes(), page, x, y, width, height, image.getBytes());
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + "_edited.pdf",
                FileResponseUtil.PDF);
    }

    // ---------------- Watermark removal / Edit text ----------------

    @PostMapping("/remove-watermark/text")
    public ResponseEntity<byte[]> removeWatermarkByText(@RequestParam("file") MultipartFile file,
                                                          @RequestParam("text") String text) throws IOException {
        byte[] result = watermarkRemovalService.removeByText(file.getBytes(), text);
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + "_no_watermark.pdf",
                FileResponseUtil.PDF);
    }

    @PostMapping("/remove-watermark/auto-image")
    public ResponseEntity<byte[]> removeWatermarkAutoImage(@RequestParam("file") MultipartFile file,
                                                             @RequestParam(value = "minFraction", defaultValue = "0.5") double minFraction)
            throws IOException {
        byte[] result = watermarkRemovalService.removeRepeatedImage(file.getBytes(), minFraction);
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + "_no_watermark.pdf",
                FileResponseUtil.PDF);
    }

    @PostMapping("/edit-text")
    public ResponseEntity<byte[]> editText(@RequestParam("file") MultipartFile file,
                                            @RequestParam(value = "pageSpec", required = false) String pageSpec,
                                            @RequestParam("find") String find,
                                            @RequestParam("replace") String replace,
                                            @RequestParam(value = "caseSensitive", defaultValue = "true") boolean caseSensitive)
            throws IOException {
        EditTextService.Result result = editTextService.replace(file.getBytes(), pageSpec, find, replace, caseSensitive);
        return ResponseEntity.ok()
                .header("X-Replaced-Count", String.valueOf(result.replaced()))
                .header("X-Skipped-Count", String.valueOf(result.skipped()))
                .header("Access-Control-Expose-Headers", "X-Replaced-Count, X-Skipped-Count, Content-Disposition")
                .headers(h -> h.setContentDisposition(
                        org.springframework.http.ContentDisposition.attachment()
                                .filename(NameUtil.baseName(file.getOriginalFilename()) + "_edited.pdf").build()))
                .contentType(FileResponseUtil.PDF)
                .body(result.pdfBytes());
    }

    // ---------------- OCR ----------------

    @PostMapping("/ocr/text")
    public ResponseEntity<byte[]> ocrText(@RequestParam("file") MultipartFile file,
                                           @RequestParam(value = "language", defaultValue = "eng") String language,
                                           @RequestParam(value = "dpi", defaultValue = "300") int dpi) throws IOException {
        String text = ocrService.extractText(file.getBytes(), language, dpi);
        return FileResponseUtil.file(text.getBytes(java.nio.charset.StandardCharsets.UTF_8),
                NameUtil.baseName(file.getOriginalFilename()) + "_ocr.txt", FileResponseUtil.TEXT);
    }

    @PostMapping("/ocr/searchable")
    public ResponseEntity<byte[]> ocrSearchable(@RequestParam("file") MultipartFile file,
                                                 @RequestParam(value = "language", defaultValue = "eng") String language,
                                                 @RequestParam(value = "dpi", defaultValue = "300") int dpi,
                                                 @RequestParam(value = "minConfidence", defaultValue = "0") float minConfidence)
            throws IOException {
        byte[] result = ocrService.makeSearchable(file.getBytes(), language, dpi, minConfidence);
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + "_searchable.pdf",
                FileResponseUtil.PDF);
    }

    // ---------------- Extract tables / images, convert to Word / JPG ----------------

    @PostMapping("/extract-tables")
    public ResponseEntity<byte[]> extractTables(@RequestParam("file") MultipartFile file,
                                                 @RequestParam(value = "pageSpec", required = false) String pageSpec,
                                                 @RequestParam(value = "format", defaultValue = "xlsx") String format)
            throws IOException {
        String baseName = NameUtil.baseName(file.getOriginalFilename());
        byte[] bytes = file.getBytes();
        int totalPages;
        try (PDDocument doc = Loader.loadPDF(bytes)) {
            totalPages = doc.getNumberOfPages();
        }
        List<Integer> pages = PageRangeUtil.parseOnePageNumbers(pageSpec, totalPages);
        List<List<List<String>>> tables = tableExtractionService.extractTablesByPage(bytes, pages);

        if ("csv".equalsIgnoreCase(format)) {
            if (tables.size() == 1) {
                return FileResponseUtil.file(tableExtractionService.toCsv(tables.get(0)), baseName + ".csv",
                        FileResponseUtil.CSV);
            }
            Map<String, byte[]> csvFiles = new LinkedHashMap<>();
            for (int i = 0; i < tables.size(); i++) {
                csvFiles.put(baseName + "_page" + pages.get(i) + ".csv", tableExtractionService.toCsv(tables.get(i)));
            }
            return FileResponseUtil.file(ZipUtil.zip(csvFiles), baseName + "_tables.zip", FileResponseUtil.ZIP);
        }
        return FileResponseUtil.file(tableExtractionService.toXlsx(tables), baseName + ".xlsx", FileResponseUtil.XLSX);
    }

    @PostMapping("/extract-images")
    public ResponseEntity<byte[]> extractImages(@RequestParam("file") MultipartFile file) throws IOException {
        Map<String, byte[]> images = imageExtractionService.extractImages(file.getBytes());
        if (images.isEmpty()) {
            throw new IllegalStateException("No embedded images were found in this PDF.");
        }
        String baseName = NameUtil.baseName(file.getOriginalFilename());
        if (images.size() == 1) {
            Map.Entry<String, byte[]> only = images.entrySet().iterator().next();
            return FileResponseUtil.file(only.getValue(), only.getKey(),
                    org.springframework.http.MediaType.IMAGE_PNG);
        }
        return FileResponseUtil.file(ZipUtil.zip(images), baseName + "_images.zip", FileResponseUtil.ZIP);
    }

    @PostMapping("/to-word")
    public ResponseEntity<byte[]> toWord(@RequestParam("file") MultipartFile file) throws IOException {
        byte[] result = wordConversionService.toDocx(file.getBytes());
        return FileResponseUtil.file(result, NameUtil.baseName(file.getOriginalFilename()) + ".docx",
                FileResponseUtil.DOCX);
    }

    @PostMapping("/to-jpg")
    public ResponseEntity<byte[]> toJpg(@RequestParam("file") MultipartFile file,
                                         @RequestParam(value = "dpi", defaultValue = "150") int dpi) throws IOException {
        String baseName = NameUtil.baseName(file.getOriginalFilename());
        Map<String, byte[]> images = jpgConversionService.toJpg(file.getBytes(), baseName, dpi);
        if (images.size() == 1) {
            Map.Entry<String, byte[]> only = images.entrySet().iterator().next();
            return FileResponseUtil.file(only.getValue(), only.getKey(), FileResponseUtil.JPEG);
        }
        return FileResponseUtil.file(ZipUtil.zip(images), baseName + "_jpg.zip", FileResponseUtil.ZIP);
    }
}
