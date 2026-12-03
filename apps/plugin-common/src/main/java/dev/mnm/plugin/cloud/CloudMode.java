package dev.mnm.plugin.cloud;

import dev.mnm.plugin.PluginConfig;
import java.nio.file.Path;
import java.util.Map;
import java.util.Optional;

/**
 * Decides whether this server runs as a dynamic cloud instance.
 *
 * <ul>
 *   <li>{@code cloud-mode=off}: always a static server (token registration, credentials.properties).
 *   <li>{@code cloud-mode=dynamic}: always a dynamic instance – a missing group or key is an error.
 *   <li>{@code cloud-mode=auto}: dynamic when an enrollment key is available and a cloud system,
 *       {@code NEXORA_*} variables or a configured group identify the instance; otherwise static,
 *       so existing installations behave exactly as before.
 * </ul>
 */
public final class CloudMode {
    private CloudMode() {}

    public record Decision(CloudIdentity identity, String enrollmentKey) {}

    public static Optional<Decision> decide(PluginConfig config, Map<String, String> env, Path workDir) {
        if ("off".equals(config.cloudMode())) return Optional.empty();
        String key = first(env.get(CloudIdentity.ENV_ENROLLMENT_KEY), config.cloudEnrollmentKey());
        String systemPath = System.getProperty(CloudIdentity.CLOUDNET_PATH_PROPERTY);
        boolean forced = "dynamic".equals(config.cloudMode());
        if (!forced) {
            boolean environment = CloudIdentity.cloudEnvironment(env, workDir, systemPath) || !config.cloudGroup().isEmpty();
            if (key == null || !environment) return Optional.empty();
        }
        if (key == null) throw new IllegalStateException("cloud-mode=dynamic needs an enrollment key (NEXORA_ENROLLMENT_KEY or cloud-enrollment-key)");
        Optional<CloudIdentity> identity = CloudIdentity.resolve(config.cloudProvider(), env, workDir, config.cloudGroup(), config.cloudServerName(), systemPath);
        if (identity.isEmpty()) {
            throw new IllegalStateException("No server group for this dynamic instance: set cloud-group, NEXORA_SERVER_GROUP or run it from a CloudNet task / SimpleCloud group");
        }
        return Optional.of(new Decision(identity.get(), key));
    }

    /** "nxe_…" key id and secret, or null when malformed. */
    public static String[] splitKey(String enrollmentKey) {
        int dot = enrollmentKey.indexOf('.');
        if (dot <= 0 || dot == enrollmentKey.length() - 1) return null;
        String keyId = enrollmentKey.substring(0, dot).trim();
        String secret = enrollmentKey.substring(dot + 1).trim();
        if (!keyId.startsWith("nxe_") || secret.length() < 32) return null;
        return new String[] {keyId, secret};
    }

    private static String first(String... values) {
        for (String v : values) if (v != null && !v.isBlank()) return v.trim();
        return null;
    }
}
