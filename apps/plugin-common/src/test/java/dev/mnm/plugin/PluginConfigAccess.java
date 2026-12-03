package dev.mnm.plugin;

import java.util.Properties;

/** Test helper: builds a {@link PluginConfig} for tests in other packages. */
public final class PluginConfigAccess {
    private PluginConfigAccess() {}

    public static PluginConfig from(Properties properties) {
        return PluginConfig.fromProperties(properties);
    }
}
