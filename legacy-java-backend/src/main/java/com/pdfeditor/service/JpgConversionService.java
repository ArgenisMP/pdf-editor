package com.pdfeditor.service;

import com.pdfeditor.util.PdfBytesUtil;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.rendering.ImageType;
import org.apache.pdfbox.rendering.PDFRenderer;
import org.springframework.stereotype.Service;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;

/** Rasterizes PDF pages to JPEG images. */
@Service
public class JpgConversionService {

    public Map<String, byte[]> toJpg(byte[] pdfBytes, String baseName, int dpi) throws IOException {
        Map<String, byte[]> images = new LinkedHashMap<>();
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            PDFRenderer renderer = new PDFRenderer(document);
            int pageCount = document.getNumberOfPages();
            for (int i = 0; i < pageCount; i++) {
                BufferedImage image = renderer.renderImageWithDPI(i, dpi, ImageType.RGB);
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                ImageIO.write(image, "jpg", baos);
                String name = pageCount == 1 ? baseName + ".jpg" : baseName + "_page" + (i + 1) + ".jpg";
                images.put(name, baos.toByteArray());
            }
        }
        return images;
    }
}
