package com.example;

import com.example.ext.ExternalUtil;

/**
 * 依赖外部 sources jar 的调用方。
 */
public class UsesExternal {
    public String run() {
        return ExternalUtil.wrap("x");
    }
}
