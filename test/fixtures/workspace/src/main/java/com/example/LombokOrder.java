package com.example;

/**
 * 模拟 Lombok @Data：只有字段，没有手写访问器。
 */
public class LombokOrder extends LombokBase {
    private Long id;
    private String amount;
}
