package dev.mnm.plugin.cloud;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.gson.JsonObject;
import dev.mnm.plugin.PluginConfig;
import dev.mnm.plugin.PluginConfigAccess;
import java.io.IOException;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.Properties;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class CloudIdentityTest {
    private static final String KEY = "nxe_abcdefghijklmnop." + "s".repeat(43);

    @TempDir
    Path dir;

    private static PluginConfig config(String extra) throws IOException {
        Properties p = new Properties();
        p.load(new StringReader("backend-url=http://localhost:3000\n" + extra));
        return PluginConfigAccess.from(p);
    }

    /** A CloudNet v4 service directory as written by the node (structure of DocumentWrapperConfiguration). */
    private void cloudNetService(String task, int number, String uniqueId) throws IOException {
        Files.createDirectories(dir.resolve(".wrapper"));
        String json = """
                {"connectionKey":"SECRET-MUST-NOT-BE-READ","serviceConfiguration":{
                  "serviceId":{"taskName":"%s","nameSplitter":"-","taskServiceId":%d,"uniqueId":"%s","nodeUniqueId":"Node-1","environmentName":"PAPER"},
                  "templates":[{"prefix":"Lobby","name":"default","storage":"local"}],"staticService":false}}
                """.formatted(task, number, uniqueId);
        Files.writeString(dir.resolve(".wrapper/wrapper.json"), json, StandardCharsets.UTF_8);
    }

    @Test
    void readsTheCloudNetServiceIdentity() throws IOException {
        cloudNetService("Lobby", 2, "0b0c6e2e-0000-4000-8000-000000000002");
        CloudIdentity id = CloudIdentity.resolve("auto", Map.of(), dir, "", "", null).orElseThrow();
        assertEquals("CLOUDNET", id.provider());
        assertEquals("Lobby", id.group());
        assertEquals("Lobby-2", id.name());
        assertEquals("0b0c6e2e-0000-4000-8000-000000000002", id.instanceId());
        assertEquals("Lobby/default", id.templateName());
        assertFalse(id.toString().contains("SECRET"), "the CloudNet connection key is never read into the identity");
    }

    @Test
    void readsSimpleCloudVariables() {
        Map<String, String> env = Map.of("SIMPLECLOUD_GROUP", "lobby", "SIMPLECLOUD_SERVER_NAME", "lobby-3", "SIMPLECLOUD_UNIQUE_ID", "f2c1");
        CloudIdentity id = CloudIdentity.resolve("auto", env, dir, "", "", null).orElseThrow();
        assertEquals("SIMPLECLOUD", id.provider());
        assertEquals("lobby", id.group());
        assertEquals("lobby-3", id.name());
        assertEquals("f2c1", id.instanceId());
        assertNull(id.templateName());
    }

    @Test
    void explicitNexoraVariablesWin() throws IOException {
        cloudNetService("Lobby", 1, "u-1");
        Map<String, String> env = Map.of("NEXORA_SERVER_GROUP", "Hub", "NEXORA_SERVER_NAME", "Hub-1", "NEXORA_INSTANCE_ID", "pod-abc", "NEXORA_TEMPLATE", "hub");
        CloudIdentity id = CloudIdentity.resolve("auto", env, dir, "", "", null).orElseThrow();
        assertEquals("Hub", id.group());
        assertEquals("Hub-1", id.name());
        assertEquals("pod-abc", id.instanceId());
        assertEquals("hub", id.templateName());
    }

    @Test
    void neverSharesARuntimeIdentityWithoutAnInstanceId() {
        // Generic setup: only the group is known (e.g. from the template's config).
        CloudIdentity a = CloudIdentity.resolve("generic", Map.of(), dir, "Lobby", "", null).orElseThrow();
        CloudIdentity b = CloudIdentity.resolve("generic", Map.of(), dir, "Lobby", "", null).orElseThrow();
        assertNotEquals(a.instanceId(), b.instanceId());
        assertNotEquals(a.processId(), b.processId());
        assertTrue(a.name().startsWith("Lobby-"));
        assertNotEquals(a.name(), b.name());
    }

    @Test
    void everyStartIsANewProcess() {
        CloudIdentity a = CloudIdentity.resolve("generic", Map.of("NEXORA_INSTANCE_ID", "svc-1"), dir, "Lobby", "Lobby-1", null).orElseThrow();
        CloudIdentity again = a.withNewProcess();
        assertEquals("svc-1", again.instanceId());
        assertNotEquals(a.processId(), again.processId());
    }

    @Test
    void rejectsUnsafeNames() {
        assertThrows(IllegalArgumentException.class, () -> CloudIdentity.resolve("generic", Map.of("NEXORA_SERVER_NAME", "Lobby 1;drop"), dir, "Lobby", "", null));
        assertThrows(IllegalArgumentException.class, () -> CloudIdentity.resolve("generic", Map.of(), dir, "../Lobby", "", null));
    }

    @Test
    void autoModeKeepsStaticServersStatic() throws IOException {
        // No enrollment key: an existing (static) installation is never switched to cloud mode.
        cloudNetService("Lobby", 1, "u-1");
        assertTrue(CloudMode.decide(config(""), Map.of(), dir).isEmpty());
        // Key but no cloud environment and no group: static as well.
        assertTrue(CloudMode.decide(config("cloud-enrollment-key=" + KEY), Map.of(), dir.resolve("elsewhere")).isEmpty());
    }

    @Test
    void autoModeDetectsTemplateInstances() throws IOException {
        cloudNetService("Lobby", 1, "u-1");
        var decision = CloudMode.decide(config(""), Map.of("NEXORA_ENROLLMENT_KEY", KEY), dir).orElseThrow();
        assertEquals("Lobby-1", decision.identity().name());
        assertEquals(KEY, decision.enrollmentKey());
        // The same template config (group in config.properties) on a generic host.
        var generic = CloudMode.decide(config("cloud-group=Lobby\ncloud-enrollment-key=" + KEY), Map.of("NEXORA_SERVER_NAME", "Lobby-7"), dir.resolve("x")).orElseThrow();
        assertEquals("Lobby-7", generic.identity().name());
    }

    @Test
    void offAndDynamicOverrideDetection() throws IOException {
        cloudNetService("Lobby", 1, "u-1");
        assertTrue(CloudMode.decide(config("cloud-mode=off\ncloud-enrollment-key=" + KEY), Map.of(), dir).isEmpty());
        assertThrows(IllegalStateException.class, () -> CloudMode.decide(config("cloud-mode=dynamic"), Map.of(), dir));
        assertThrows(IllegalStateException.class, () -> CloudMode.decide(config("cloud-mode=dynamic\ncloud-enrollment-key=" + KEY), Map.of(), dir.resolve("x")));
    }

    @Test
    void splitsEnrollmentKeys() {
        assertEquals("nxe_abcdefghijklmnop", CloudMode.splitKey(KEY)[0]);
        assertNull(CloudMode.splitKey("mnm_reg_xyz." + "s".repeat(43)));
        assertNull(CloudMode.splitKey("nxe_abc.short"));
    }

    @Test
    void appliesGroupPolicies() {
        InstancePolicy policy = new InstancePolicy();
        assertTrue(policy.current().inventoryEditable());
        JsonObject response = new JsonObject();
        JsonObject instance = new JsonObject();
        instance.addProperty("group", "BedWars");
        instance.addProperty("inventoryPolicy", "DISABLED");
        instance.addProperty("statistics", false);
        response.add("instance", instance);
        policy.accept(response);
        assertFalse(policy.current().inventoryEditable());
        assertFalse(policy.current().inventorySnapshots());
        assertFalse(policy.current().statistics());
        instance.addProperty("inventoryPolicy", "something-new");
        policy.accept(response);
        assertEquals("READ_ONLY", policy.current().inventoryPolicy(), "unknown policies fail safe (no edits)");
        policy.accept(new JsonObject());
        assertTrue(policy.current().inventoryEditable(), "outside a group nothing changes");
    }
}
