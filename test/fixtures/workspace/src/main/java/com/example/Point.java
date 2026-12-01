package com.example;

/**
 * 坐标。
 */
public record Point(int x, int y) {
    public int sum() {
        return x + y;
    }
}
