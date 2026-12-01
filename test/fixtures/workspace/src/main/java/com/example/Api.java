package com.example;

import java.util.List;

/**
 * 订单服务。
 */
public interface Api {
    /**
     * 按客户查订单。
     */
    List<Order> list(Long customerId);

    /**
     * 查订单详情。
     */
    Order detail(Long id);
}
