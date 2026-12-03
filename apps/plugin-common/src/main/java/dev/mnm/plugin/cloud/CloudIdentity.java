package dev.mnm.plugin.cloud;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * Identity of one runtime instance: logical group, instance name, runtime
 * instance id and template. Read from the cloud system (CloudNet, SimpleCloud)
 * or from {@code NEXORA_*} environment variables; explicit environment
 * variables always win.
 *
 * <p>The process id is random for every start: it is what tells a restarted
 * "Lobby-1" apart from the previous one. When no runtime instance id is
 * available, a random one is used, so two servers never share an identity.
 */
public record CloudIdentity(String provider, String group, String name, String instanceId, String processId, String templateName, String source) {

    public static final String ENV_MODE = "NEXORA_CLOUD_MODE";
    public static final String ENV_GROUP = "NEXORA_SERVER_GROUP";
    public static final String ENV_NAME = "NEXORA_SERVER_NAME";
    public static final String ENV_INSTANCE_ID = "NEXORA_INSTANCE_ID";
    public static final String ENV_TEMPLATE = "NEXORA_TEMPLATE";
    public static final String ENV_ENROLLMENT_KEY = "NEXORA_ENROLLMENT_KEY";

    /** CloudNet v4 writes the service configuration to this file in every service directory. */
    static final String CLOUDNET_WRAPPER_FILE = ".wrapper/wrapper.json";
    static final String CLOUDNET_PATH_PROPERTY = "cloudnet.wrapper.config.path";

    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9_.-]{1,64}");
    private static final Pattern INSTANCE_ID = Pattern.compile("[A-Za-z0-9_.:-]{1,64}");

    /** Values detected from one source; null fields are unknown. */
    record Detected(String provider, String group, String name, String instanceId, String template, String source) {}

    /**
     * Resolves the identity.
     *
     * @param provider    configured provider (auto, generic, cloudnet, simplecloud)
     * @param env         environment variables
     * @param workDir     server working directory (CloudNet's wrapper file lives there)
     * @param configGroup group from config.properties (template-wide)
     * @param configName  fixed name from config.properties (rarely useful in templates)
     */
    public static Optional<CloudIdentity> resolve(String provider, Map<String, String> env, Path workDir, String configGroup, String configName, String systemPathProperty) {
        String wanted = provider == null || provider.isBlank() ? "auto" : provider.trim().toLowerCase(Locale.ROOT);
        Detected detected = switch (wanted) {
            case "cloudnet" -> cloudNet(workDir, systemPathProperty).orElse(null);
            case "simplecloud" -> simpleCloud(env).orElse(null);
            case "generic" -> null;
            default -> cloudNet(workDir, systemPathProperty).or(() -> simpleCloud(env)).orElse(null);
        };
        String providerName = detected != null ? detected.provider() : "GENERIC";
        String group = first(env.get(ENV_GROUP), detected == null ? null : detected.group(), configGroup);
        String name = first(env.get(ENV_NAME), detected == null ? null : detected.name(), configName);
        String instanceId = first(env.get(ENV_INSTANCE_ID), detected == null ? null : detected.instanceId());
        String template = first(env.get(ENV_TEMPLATE), detected == null ? null : detected.template());
        if (group == null) return Optional.empty();
        if (!NAME.matcher(group).matches()) throw new IllegalArgumentException("Invalid server group \"" + group + "\" (letters, digits, _ . - only)");

        String processId = UUID.randomUUID().toString();
        if (instanceId == null || !INSTANCE_ID.matcher(instanceId).matches()) instanceId = "rnd-" + processId;
        if (name == null) name = group + "-" + instanceId.replaceAll("[^A-Za-z0-9]", "").substring(0, Math.min(6, instanceId.replaceAll("[^A-Za-z0-9]", "").length()));
        if (!NAME.matcher(name).matches()) throw new IllegalArgumentException("Invalid server name \"" + name + "\" (letters, digits, _ . - only, at most 64)");
        String source = detected != null ? detected.source() : "environment/config";
        return Optional.of(new CloudIdentity(providerName, group, name, instanceId, processId, template == null || template.isBlank() ? null : template, source));
    }

    /** Same identity, new process id: used after the backend timed this process out. */
    public CloudIdentity withNewProcess() {
        return new CloudIdentity(provider, group, name, instanceId.startsWith("rnd-") ? "rnd-" + UUID.randomUUID() : instanceId, UUID.randomUUID().toString(), templateName, source);
    }

    /** Whether a cloud system or NEXORA_* variables indicate a dynamic instance. */
    public static boolean cloudEnvironment(Map<String, String> env, Path workDir, String systemPathProperty) {
        String mode = env.get(ENV_MODE);
        if (mode != null && !mode.isBlank()) return Boolean.parseBoolean(mode.trim()) || "dynamic".equalsIgnoreCase(mode.trim());
        return env.containsKey(ENV_GROUP) || cloudNet(workDir, systemPathProperty).isPresent() || simpleCloud(env).isPresent();
    }

    /**
     * CloudNet v4: {@code .wrapper/wrapper.json} (path overridable with the
     * {@code cloudnet.wrapper.config.path} system property). Only the service
     * identity is read – never the connection key stored in the same file.
     */
    static Optional<Detected> cloudNet(Path workDir, String systemPathProperty) {
        Path file = systemPathProperty == null || systemPathProperty.isBlank() ? workDir.resolve(CLOUDNET_WRAPPER_FILE) : workDir.resolve(systemPathProperty);
        if (!Files.isRegularFile(file)) return Optional.empty();
        try (Reader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
            JsonElement root = JsonParser.parseReader(reader);
            JsonObject config = object(root, "serviceConfiguration");
            JsonObject serviceId = object(config, "serviceId");
            if (serviceId == null) return Optional.empty();
            String task = string(serviceId, "taskName");
            String splitter = string(serviceId, "nameSplitter");
            String number = string(serviceId, "taskServiceId");
            String uniqueId = string(serviceId, "uniqueId");
            String name = task != null && number != null ? task + (splitter == null ? "-" : splitter) + number : null;
            List<String> templates = new ArrayList<>();
            JsonArray list = config.has("templates") && config.get("templates").isJsonArray() ? config.getAsJsonArray("templates") : new JsonArray();
            for (JsonElement t : list) {
                if (!t.isJsonObject()) continue;
                String prefix = string(t.getAsJsonObject(), "prefix");
                String templateName = string(t.getAsJsonObject(), "name");
                if (templateName != null) templates.add(prefix == null ? templateName : prefix + "/" + templateName);
            }
            String template = templates.isEmpty() ? null : String.join(", ", templates);
            if (template != null && template.length() > 128) template = template.substring(0, 128);
            return Optional.of(new Detected("CLOUDNET", task, name, uniqueId, template, "CloudNet " + CLOUDNET_WRAPPER_FILE));
        } catch (IOException | RuntimeException e) {
            return Optional.empty();
        }
    }

    /** SimpleCloud v3 sets these variables on every server it starts (it does not expose the template). */
    static Optional<Detected> simpleCloud(Map<String, String> env) {
        String group = env.get("SIMPLECLOUD_GROUP");
        if (group == null || group.isBlank()) return Optional.empty();
        return Optional.of(new Detected("SIMPLECLOUD", group.trim(), blankToNull(env.get("SIMPLECLOUD_SERVER_NAME")), blankToNull(env.get("SIMPLECLOUD_UNIQUE_ID")), null, "SimpleCloud environment"));
    }

    private static JsonObject object(JsonElement element, String key) {
        if (element == null || !element.isJsonObject()) return null;
        JsonElement value = element.getAsJsonObject().get(key);
        return value != null && value.isJsonObject() ? value.getAsJsonObject() : null;
    }

    private static String string(JsonObject object, String key) {
        JsonElement value = object.get(key);
        if (value == null || !value.isJsonPrimitive()) return null;
        String s = value.getAsString().trim();
        return s.isEmpty() ? null : s;
    }

    private static String first(String... values) {
        for (String v : values) if (v != null && !v.isBlank()) return v.trim();
        return null;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }
}
