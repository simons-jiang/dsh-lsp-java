package com.example;

/**
 * 枚举。
 */
public enum Kind {
    FIRST("first"),
    SECOND("second");

    private final String label;

    Kind(String label) {
        this.label = label;
    }

    public String label() {
        return label;
    }
}
