package com.pdfeditor.util;

import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;

import java.nio.file.Files;
import java.nio.file.Path;

/** Builds a downloadable file response from in-memory bytes or a temp file on disk. */
public final class FileResponseUtil {

    private FileResponseUtil() {
    }

    public static ResponseEntity<byte[]> file(byte[] bytes, String filename, MediaType mediaType) {
        HttpHeaders headers = new HttpHeaders();
        headers.setContentDisposition(ContentDisposition.attachment().filename(filename).build());
        return ResponseEntity.ok().headers(headers).contentType(mediaType).body(bytes);
    }

    public static ResponseEntity<byte[]> fromPath(Path path, String filename, MediaType mediaType) throws java.io.IOException {
        byte[] bytes = Files.readAllBytes(path);
        return file(bytes, filename, mediaType);
    }

    public static final MediaType PDF = MediaType.APPLICATION_PDF;
    public static final MediaType ZIP = MediaType.valueOf("application/zip");
    public static final MediaType JPEG = MediaType.IMAGE_JPEG;
    public static final MediaType DOCX = MediaType.valueOf("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    public static final MediaType XLSX = MediaType.valueOf("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    public static final MediaType CSV = MediaType.valueOf("text/csv");
    public static final MediaType TEXT = MediaType.TEXT_PLAIN;
}
