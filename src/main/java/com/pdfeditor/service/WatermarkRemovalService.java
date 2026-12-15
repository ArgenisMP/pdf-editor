package com.pdfeditor.service;

import com.pdfeditor.util.ContentStreamRewriteUtil;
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
import org.apache.pdfbox.pdmodel.graphics.PDXObject;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.springframework.stereotype.Service;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Removes watermarks heuristically, the way most free PDF tools do it: there is no
 * generic "watermark" flag in the PDF spec, so we either (a) strip text-drawing
 * operators whose decoded string contains a given phrase, or (b) auto-detect an
 * image that is repeated, byte-identical, across most pages and drop the operator
 * that paints it. Content the watermark is merged into (e.g. flattened into the
 * page's background raster) cannot be separated this way; this handles the common
 * case of a watermark added as its own text or image object.
 */
@Service
public class WatermarkRemovalService {

    public byte[] removeByText(byte[] pdfBytes, String watermarkText) throws IOException {
        String needle = watermarkText.toLowerCase(Locale.ROOT);
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            for (PDPage page : document.getPages()) {
                stripMatchingText(document, page, needle);
            }
            return PdfBytesUtil.toBytes(document);
        }
    }

    public byte[] removeRepeatedImage(byte[] pdfBytes, double minFractionOfPages) throws IOException {
        try (PDDocument document = PdfBytesUtil.load(pdfBytes)) {
            int totalPages = document.getNumberOfPages();
            Map<String, Integer> hashCounts = new HashMap<>();
            Map<String, byte[]> firstHashBytes = new HashMap<>();
            for (PDPage page : document.getPages()) {
                for (String hash : imageHashesOnPage(page)) {
                    hashCounts.merge(hash, 1, Integer::sum);
                }
            }
            String watermarkHash = null;
            int bestCount = 0;
            for (Map.Entry<String, Integer> entry : hashCounts.entrySet()) {
                if (entry.getValue() >= Math.max(2, minFractionOfPages * totalPages) && entry.getValue() > bestCount) {
                    watermarkHash = entry.getKey();
                    bestCount = entry.getValue();
                }
            }
            if (watermarkHash == null) {
                throw new IllegalStateException(
                        "No image appears to repeat across enough pages to be an automatically detected watermark. "
                                + "Try specifying the watermark text instead.");
            }
            for (PDPage page : document.getPages()) {
                removeImageDrawOps(document, page, watermarkHash);
            }
            return PdfBytesUtil.toBytes(document);
        }
    }

    // ---- text-based removal ----

    private void stripMatchingText(PDDocument document, PDPage page, String needleLower) throws IOException {
        List<Object> tokens = new PDFStreamParser(page).parse();
        List<Object> filtered = new ArrayList<>(tokens.size());
        for (Object token : tokens) {
            if (token instanceof Operator operator && isShowTextOp(operator.getName())) {
                // the preceding operand(s) are the string(s) this operator shows; drop both if they match
                Object operand = filtered.isEmpty() ? null : filtered.get(filtered.size() - 1);
                if (containsNeedle(operand, needleLower)) {
                    filtered.remove(filtered.size() - 1);
                    continue; // drop the operator too
                }
            }
            filtered.add(token);
        }
        ContentStreamRewriteUtil.writeTokens(document, page, filtered);
    }

    private boolean isShowTextOp(String name) {
        return OperatorName.SHOW_TEXT.equals(name)
                || OperatorName.SHOW_TEXT_ADJUSTED.equals(name)
                || OperatorName.SHOW_TEXT_LINE.equals(name)
                || OperatorName.SHOW_TEXT_LINE_AND_SPACE.equals(name);
    }

    private boolean containsNeedle(Object operand, String needleLower) {
        if (operand instanceof COSString cosString) {
            return cosString.getString().toLowerCase(Locale.ROOT).contains(needleLower);
        }
        if (operand instanceof COSArray array) {
            StringBuilder sb = new StringBuilder();
            for (COSBase item : array) {
                if (item instanceof COSString s) {
                    sb.append(s.getString());
                }
            }
            return sb.toString().toLowerCase(Locale.ROOT).contains(needleLower);
        }
        return false;
    }

    // ---- repeated-image removal ----

    private List<String> imageHashesOnPage(PDPage page) throws IOException {
        List<String> hashes = new ArrayList<>();
        PDResources resources = page.getResources();
        if (resources == null) {
            return hashes;
        }
        for (COSName name : resources.getXObjectNames()) {
            PDXObject xObject = resources.getXObject(name);
            if (xObject instanceof PDImageXObject imageXObject) {
                hashes.add(hashImage(imageXObject));
            }
        }
        return hashes;
    }

    private String hashImage(PDImageXObject imageXObject) throws IOException {
        BufferedImage buffered = imageXObject.getImage();
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        ImageIO.write(buffered, "png", baos);
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] hash = digest.digest(baos.toByteArray());
            StringBuilder sb = new StringBuilder();
            for (byte b : hash) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
    }

    private void removeImageDrawOps(PDDocument document, PDPage page, String watermarkHash) throws IOException {
        PDResources resources = page.getResources();
        if (resources == null) {
            return;
        }
        List<COSName> namesToDrop = new ArrayList<>();
        for (COSName name : resources.getXObjectNames()) {
            PDXObject xObject = resources.getXObject(name);
            if (xObject instanceof PDImageXObject imageXObject && watermarkHash.equals(hashImage(imageXObject))) {
                namesToDrop.add(name);
            }
        }
        if (namesToDrop.isEmpty()) {
            return;
        }
        List<Object> tokens = new PDFStreamParser(page).parse();
        List<Object> filtered = new ArrayList<>(tokens.size());
        for (Object token : tokens) {
            if (token instanceof Operator operator && OperatorName.DRAW_OBJECT.equals(operator.getName())) {
                Object operand = filtered.isEmpty() ? null : filtered.get(filtered.size() - 1);
                if (operand instanceof COSName cosName && namesToDrop.contains(cosName)) {
                    filtered.remove(filtered.size() - 1);
                    continue;
                }
            }
            filtered.add(token);
        }
        ContentStreamRewriteUtil.writeTokens(document, page, filtered);
    }
}
