package com.pdfeditor.util;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.File;

/**
 * Different base images/distros install Tesseract's language data under different,
 * version-numbered folders (e.g. ".../5/tessdata" on Ubuntu 24.04, ".../4.00/tessdata"
 * on older distros). Rather than hard-code one, use the configured path if it exists,
 * otherwise fall back to the common alternatives so the app still works when deployed
 * on a different base image.
 */
public final class TessdataLocator {

    private static final Logger log = LoggerFactory.getLogger(TessdataLocator.class);

    private static final String[] FALLBACK_PATHS = {
            "/usr/share/tesseract-ocr/5/tessdata",
            "/usr/share/tesseract-ocr/4.00/tessdata",
            "/usr/share/tesseract-ocr/tessdata",
            "/usr/share/tessdata",
            "/usr/local/share/tessdata",
    };

    private TessdataLocator() {
    }

    public static String resolve(String configuredPath) {
        if (isValid(configuredPath)) {
            return configuredPath;
        }
        for (String candidate : FALLBACK_PATHS) {
            if (isValid(candidate)) {
                log.warn("Configured tessdata path '{}' not found; using '{}' instead.", configuredPath, candidate);
                return candidate;
            }
        }
        log.warn("No tessdata directory found (checked '{}' and the usual fallback locations). "
                + "OCR requests will fail until tesseract-ocr's language data is installed.", configuredPath);
        return configuredPath;
    }

    private static boolean isValid(String path) {
        if (path == null || path.isBlank()) {
            return false;
        }
        File dir = new File(path);
        return dir.isDirectory() && dir.listFiles((d, name) -> name.endsWith(".traineddata")) != null
                && dir.listFiles((d, name) -> name.endsWith(".traineddata")).length > 0;
    }
}
