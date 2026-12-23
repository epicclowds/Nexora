package dev.mnm.paper;

import dev.mnm.paper.api.ChatLogApi;
import dev.mnm.paper.inventory.InventoryEditor;
import dev.mnm.paper.scheduler.Tasks;
import dev.mnm.plugin.log.CommandPrivacy;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.Container;
import org.bukkit.entity.ArmorStand;
import org.slf4j.Logger;

/**
 * {@code /nexora selftest}: checks on the running server that every scheduler
 * runs work on the thread that owns it – global, asynchronous, region (a block
 * and a real container inventory edit with compare-and-set) and entity (a
 * temporary armor stand) – and that chat text and console commands reach the
 * activity log redacted (nothing is sent). Used by CI on Paper, Folia and Canvas; safe on live
 * servers (a chest and an armor stand exist for one tick above spawn and are
 * removed again).
 */
final class SelfTest {
    private final Tasks tasks;
    private final ServerSoftware software;
    private final ActivityLogListener activityLog;
    private final Logger logger;

    SelfTest(Tasks tasks, ServerSoftware software, ActivityLogListener activityLog, Logger logger) {
        this.tasks = tasks;
        this.software = software;
        this.activityLog = activityLog;
        this.logger = logger;
    }

    private void checkActivityLog(List<String> problems, List<String> passed) {
        int before = problems.size();
        try {
            if (Bukkit.getServicesManager().load(ChatLogApi.class) != activityLog) problems.add("the chat log API is not registered");
            // The console command that started this test must have been observed.
            if (activityLog.lastServerCommandName() == null) problems.add("console commands do not reach the command log");
            if (!"Hello world".equals(ActivityLogListener.plain(Component.text("Hello ").append(Component.text("world"))))) problems.add("chat text is not serialised");
            CommandPrivacy.Redacted login = CommandPrivacy.redact("/login self-test-secret", new CommandPrivacy.Rules(true, java.util.Set.of("login"), java.util.Set.of()));
            if (!CommandPrivacy.REDACTED.equals(login.arguments())) problems.add("sensitive command arguments are not redacted");
        } catch (RuntimeException | LinkageError e) {
            problems.add("activity log check failed: " + e);
        }
        if (problems.size() == before) passed.add("activity log");
    }

    /** Runs all checks; completes with the list of problems (empty = passed). */
    CompletableFuture<List<String>> run() {
        List<String> problems = java.util.Collections.synchronizedList(new ArrayList<>());
        List<String> passed = java.util.Collections.synchronizedList(new ArrayList<>());

        checkActivityLog(problems, passed);

        CompletableFuture<Location> global = new CompletableFuture<>();
        tasks.global(() -> {
            if (!tasks.onGlobalThread()) problems.add("global task did not run on the global/main thread");
            else passed.add("global");
            World world = Bukkit.getWorlds().getFirst();
            Location spawn = world.getSpawnLocation();
            int y = Math.min(world.getMaxHeight() - 2, spawn.getBlockY() + 3);
            global.complete(new Location(world, spawn.getBlockX(), y, spawn.getBlockZ()));
        });

        CompletableFuture<Void> async = new CompletableFuture<>();
        tasks.async(() -> {
            if (tasks.onGlobalThread()) problems.add("async task ran on the global/main thread");
            else passed.add("async");
            async.complete(null);
        });

        CompletableFuture<Void> region = global.thenCompose(location -> location.getWorld().getChunkAtAsync(location).thenCompose(chunk -> {
            CompletableFuture<ArmorStand> spawned = new CompletableFuture<>();
            tasks.region(location, () -> {
                try {
                    if (!tasks.ownsLocation(location)) problems.add("region task does not own its location");
                    Block block = location.getBlock();
                    Material previous = block.getType();
                    block.setType(Material.CHEST, false);
                    if (block.getState(false) instanceof Container container) {
                        List<String> inventory = InventoryEditor.selfCheck(container.getInventory());
                        problems.addAll(inventory);
                        if (inventory.isEmpty()) passed.add("region+inventory+formatting");
                        container.getInventory().clear();
                    } else {
                        problems.add("could not place a test chest");
                    }
                    block.setType(previous, false);
                    spawned.complete(location.getWorld().spawn(location, ArmorStand.class, stand -> {
                        stand.setInvisible(true);
                        stand.setGravity(false);
                        stand.setPersistent(false);
                    }));
                } catch (RuntimeException | LinkageError e) {
                    problems.add("region task failed: " + e);
                    spawned.complete(null);
                }
            });
            return spawned;
        })).thenCompose(stand -> {
            CompletableFuture<Void> entity = new CompletableFuture<>();
            if (stand == null) return CompletableFuture.completedFuture(null);
            boolean scheduled = tasks.entity(stand, () -> {
                if (!tasks.ownsEntity(stand)) problems.add("entity task does not own its entity");
                else passed.add("entity");
                stand.remove();
                entity.complete(null);
            }, () -> {
                problems.add("test entity was removed before its task ran");
                entity.complete(null);
            });
            if (!scheduled) {
                problems.add("entity scheduler refused the test entity");
                entity.complete(null);
            }
            return entity;
        });

        return CompletableFuture.allOf(async, region).orTimeout(30, TimeUnit.SECONDS).handle((ok, error) -> {
            if (error != null) problems.add("timed out or failed: " + error);
            String platform = software.family() + (software.regionThreading() ? " (region threading)" : " (main thread)");
            if (problems.isEmpty()) logger.info("Nexora self-test passed on {}: {}", platform, String.join(", ", passed));
            else logger.error("Nexora self-test FAILED on {}: {}", platform, String.join("; ", problems));
            return List.copyOf(problems);
        });
    }
}
