package com.example;

/**
 * 静态工具。
 */
public final class Helper {
    private Helper() {
    }

    /**
     * 生成标签。
     */
    public static String label(Long id) {
        return "id-" + id;
    }
}
