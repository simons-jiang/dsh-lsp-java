package com.example;

/**
 * 调用方。中文注释用于位置测试：😀 订单 😀
 */
public class Caller {
    private final Api api = new ApiImpl();

    /**
     * 取订单名。
     */
    public String nameOf(Long id) {
        Order order = api.detail(id);
        return order.getName();
    }
}
