package com.example;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

/**
 * 标记注解。
 */
@Retention(RetentionPolicy.RUNTIME)
public @interface Marker {
    String value() default "";
}
