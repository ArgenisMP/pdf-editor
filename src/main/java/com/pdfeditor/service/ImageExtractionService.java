package com.pdfeditor.service;

import com.pdfeditor.util.PdfBytesUtil;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDResources;
import org.apache.pdfbox.pdmodel.graphics.PDXObject;
import org.apache.pdfbox.pdmodel.graphics.form.PDFormXObject;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.springframework.stereotype.Service;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;

/** Pulls every embedded raster image out of a PDF, page by page, including images nested in form XObjects. */
@Service
public class ImageExtractionService {

    public Map<String, byte[]> extractImages(byte[] pdfBytes) throws IOException {
        Map<String, byte[]> images = new LinkedHashMap<>();
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            int pageIndex = 1;
            for (PDPage page : document.getPages()) {
                int[] counter = {1};
                extractFromResources(page.getResources(), images, pageIndex, counter);
                pageIndex++;
            }
        }
        return images;
    }

    private void extractFromResources(PDResources resources, Map<String, byte[]> images, int pageIndex, int[] counter)
            throws IOException {
        if (resources == null) {
            return;
        }
        for (COSName name : resources.getXObjectNames()) {
            PDXObject xObject = resources.getXObject(name);
            if (xObject instanceof PDImageXObject imageXObject) {
                BufferedImage buffered = imageXObject.getImage();
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                ImageIO.write(buffered, "png", baos);
                String fileName = "page" + pageIndex + "_image" + counter[0] + ".png";
                images.put(fileName, baos.toByteArray());
                counter[0]++;
            } else if (xObject instanceof PDFormXObject formXObject) {
                extractFromResources(formXObject.getResources(), images, pageIndex, counter);
            }
        }
    }
}
