package com.pdfeditor.util;

import java.util.ArrayList;
import java.util.List;

/** Parses user-supplied page specs like "1-3,5,8-10" (1-based, inclusive) into 0-based page indices. */
public final class PageRangeUtil {

    private PageRangeUtil() {
    }

    /** @return 1-based page numbers, in the order the user wrote them (duplicates allowed, used for reordering). */
    public static List<Integer> parseOnePageNumbers(String spec, int totalPages) {
        List<Integer> result = new ArrayList<>();
        if (spec == null || spec.isBlank()) {
            for (int i = 1; i <= totalPages; i++) {
                result.add(i);
            }
            return result;
        }
        for (String part : spec.split(",")) {
            part = part.trim();
            if (part.isEmpty()) {
                continue;
            }
            if (part.contains("-")) {
                String[] bounds = part.split("-", 2);
                int start = Integer.parseInt(bounds[0].trim());
                int end = Integer.parseInt(bounds[1].trim());
                if (start <= end) {
                    for (int i = start; i <= end; i++) {
                        result.add(i);
                    }
                } else {
                    for (int i = start; i >= end; i--) {
                        result.add(i);
                    }
                }
            } else {
                result.add(Integer.parseInt(part));
            }
        }
        for (int p : result) {
            if (p < 1 || p > totalPages) {
                throw new IllegalArgumentException("Page " + p + " is out of range 1-" + totalPages);
            }
        }
        return result;
    }

    /** Splits a page spec into separate groups, one output document per group: "1-3,5" (merge) vs "1-3|5" (split groups). */
    public static List<List<Integer>> parseGroups(String spec, int totalPages) {
        List<List<Integer>> groups = new ArrayList<>();
        if (spec == null || spec.isBlank()) {
            for (int i = 1; i <= totalPages; i++) {
                List<Integer> single = new ArrayList<>();
                single.add(i);
                groups.add(single);
            }
            return groups;
        }
        for (String group : spec.split("\\|")) {
            groups.add(parseOnePageNumbers(group, totalPages));
        }
        return groups;
    }
}
