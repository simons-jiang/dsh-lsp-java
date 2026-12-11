package com.example;

import java.util.List;
import static com.example.Helper.label;

/**
 * 覆盖泛型、枚举、record、注解、静态 import 与内部类。
 */
public class Features {
    public static class Inner {
        public String name() {
            return "inner";
        }
    }

    @Marker(value = "demo")
    public String run(List<Order> orders, LombokOrder lombokOrder, Point point, Kind kind) {
        String first = orders.get(0).getName();
        String amount = lombokOrder.getAmount();
        Long reviser = lombokOrder.getReviserId();
        String label = label(1L);
        Kind value = Kind.FIRST;
        String kindLabel = kind.label();
        int sum = point.x() + point.sum();
        Inner inner = new Inner();
        return first + amount + label + value + kindLabel + sum + inner.name() + annotate() + reviser;
    }

    @Marker("x")
    public String annotate() {
        return "";
    }
}
