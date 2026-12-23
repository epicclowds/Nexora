package dev.mnm.paper;

import dev.mnm.plugin.BackendConnector;
import dev.mnm.plugin.ManagedSettings;
import dev.mnm.plugin.Messages;
import dev.mnm.plugin.PluginConfig;
import dev.mnm.plugin.StatusLines;
import dev.mnm.plugin.UpdateNotifier;
import java.time.Instant;
import java.util.Locale;
import dev.mnm.plugin.punish.PunishmentCache;
import dev.mnm.plugin.punish.PunishmentFeed;
import dev.mnm.plugin.punish.PunishmentTexts;
import dev.mnm.paper.anticheat.AntiCheatBanCommand;
import dev.mnm.paper.anticheat.AntiCheatBridge;
import dev.mnm.paper.api.AntiCheatApi;
import dev.mnm.paper.api.ChatLogApi;
import dev.mnm.paper.inventory.InventorySync;
import dev.mnm.paper.scheduler.RegionTasks;
import dev.mnm.paper.scheduler.Tasks;
import dev.mnm.paper.stats.ActivityTracker;
import dev.mnm.paper.stats.StatisticsCollector;
import io.papermc.paper.command.brigadier.BasicCommand;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.util.List;
import org.bukkit.command.CommandSender;
import org.bukkit.plugin.ServicePriority;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * Backend-server plugin for Paper, Folia and Canvas: server heartbeats and
 * per-player game state. All work is scheduled through {@link Tasks}
 * (region-aware schedulers), so the same jar is correct on Paper's main
 * thread and on Folia/Canvas region threads.
 */
public final class NetworkManagerPaper extends JavaPlugin {
    static final String ADMIN_PERMISSION = "networkmanager.admin";

    private BackendConnector connector;
    private Tasks tasks;
    private InventorySync inventorySync;

    @Override
    public void onEnable() {
        migrateDataFolder();
        PluginConfig config;
        Messages messages;
        try {
            config = PluginConfig.loadOrCreate(getDataFolder().toPath(), getClassLoader());
            messages = Messages.load(getClassLoader(), config.language());
        } catch (Exception e) {
            getSLF4JLogger().error("Nexora is disabled: {}", e.getMessage());
            getServer().getPluginManager().disablePlugin(this);
            return;
        }

        ServerSoftware software = ServerSoftware.detect();
        tasks = new RegionTasks(this, software.regionThreading());
        getSLF4JLogger().info("Server software: {} {} – {}", software.family(), software.version(),
                software.regionThreading() ? "region threading (Folia scheduling: entity, region, global and async schedulers)" : "single main thread");

        ManagedSettings managed = new ManagedSettings(config, getDataFolder().toPath(), getSLF4JLogger());
        managed.bind(messages);
        PlayerStates playerStates = new PlayerStates();
        getServer().getPluginManager().registerEvents(playerStates, this);
        connector = new BackendConnector(getDataFolder().toPath(), config, new PaperPlatform(this, tasks, software, playerStates), getPluginMeta().getVersion(), getSLF4JLogger());
        connector.useManagedSettings(managed);
        BackendConnector statusSource = connector;
        // Update information from the backend's heartbeat responses. In-game notifications are off on
        // Paper by default (update-notifications=auto): the Velocity proxy notifies the network once.
        UpdateNotifier updates = new UpdateNotifier(messages, getPluginMeta().getVersion(), config.updateNotifications(), false);
        connector.onHeartbeatResponse(updates::accept);
        getServer().getPluginManager().registerEvents(new UpdateJoinListener(tasks, updates), this);
        // Chat and command log (off until enabled in the dashboard) with an API for chat plugins.
        ActivityLogListener activityLog = new ActivityLogListener(connector.activityLog());
        getServer().getPluginManager().registerEvents(activityLog, this);
        getServer().getServicesManager().register(ChatLogApi.class, activityLog, this, ServicePriority.Normal);
        SelfTest selfTest = new SelfTest(tasks, software, activityLog, getSLF4JLogger());
        getLifecycleManager().registerEventHandler(LifecycleEvents.COMMANDS, event -> event.registrar().register(
                "networkmanager",
                "Shows the Nexora connection status (\"update\": update information)",
                List.of("nm", "nexora"),
                new BasicCommand() {
                    @Override
                    public void execute(CommandSourceStack source, String[] args) {
                        CommandSender sender = source.getSender();
                        if (args.length > 0 && "selftest".equalsIgnoreCase(args[0])) {
                            if (!sender.hasPermission(ADMIN_PERMISSION)) {
                                sender.sendMessage(messages.prefixed("error.no-permission", java.util.Map.of()));
                                return;
                            }
                            selfTest.run().thenAccept(problems -> sender.sendMessage(net.kyori.adventure.text.Component.text(
                                    problems.isEmpty() ? "Nexora self-test passed (" + software.family() + ")" : "Nexora self-test failed: " + String.join("; ", problems))));
                            return;
                        }
                        if (args.length > 0 && List.of("update", "version").contains(args[0].toLowerCase(Locale.ROOT))) {
                            if (!sender.hasPermission(UpdateNotifier.CHECK_PERMISSION) && !sender.hasPermission(ADMIN_PERMISSION)) {
                                sender.sendMessage(messages.prefixed("error.no-permission", java.util.Map.of()));
                                return;
                            }
                            updates.infoLines(Instant.now()).forEach(sender::sendMessage);
                            return;
                        }
                        if (!sender.hasPermission(ADMIN_PERMISSION)) {
                            sender.sendMessage(messages.prefixed("error.no-permission", java.util.Map.of()));
                            return;
                        }
                        StatusLines.render(messages, statusSource.status(), "PAPER").forEach(sender::sendMessage);
                    }

                    @Override
                    public java.util.Collection<String> suggest(CommandSourceStack source, String[] args) {
                        if (args.length > 1) return List.of();
                        String prefix = args.length == 0 ? "" : args[0].toLowerCase(Locale.ROOT);
                        return List.of("update", "version", "selftest").stream().filter(a -> a.startsWith(prefix)).toList();
                    }

                    @Override
                    public boolean canUse(CommandSender sender) {
                        return sender.hasPermission(ADMIN_PERMISSION) || sender.hasPermission(UpdateNotifier.CHECK_PERMISSION);
                    }
                }));
        // Mutes are enforced here (chat); bans and kicks are handled by the proxy.
        PunishmentTexts texts = new PunishmentTexts(messages);
        if (config.punishmentsEnabled()) {
            PunishmentCache cache = new PunishmentCache();
            PunishmentFeed feed = new PunishmentFeed(connector.client(), cache, getDataFolder().toPath(), punishment -> {}, getSLF4JLogger());
            connector.every3Seconds(feed::poll);
            getServer().getPluginManager().registerEvents(new ChatMuteListener(cache, texts), this);
        } else {
            getSLF4JLogger().warn("punishments-enabled=false: network mutes are NOT enforced on this server.");
        }

        // AntiCheat: Java API (allow-listed integrations) and /anticheatban.
        AntiCheatBridge anticheat = new AntiCheatBridge(this, tasks, connector.client(), config.anticheatIntegrations(), config.anticheatMaxReportsPerMinute(), texts, getSLF4JLogger());
        getServer().getServicesManager().register(AntiCheatApi.class, anticheat, this, ServicePriority.Normal);
        getLifecycleManager().registerEventHandler(LifecycleEvents.COMMANDS, event -> event.registrar().register(
                "anticheatban", "Requests an AntiCheat punishment according to the network rules", List.of(), new AntiCheatBanCommand(anticheat, messages)));

        // Inventories and statistics follow the managed settings live: the
        // components are always registered and check the effective values,
        // and intervals are re-read on every timer check.
        // Server groups (cloud) can make inventories read-only or disable them and turn statistics off.
        BackendConnector policySource = connector;
        java.util.function.BooleanSupplier statisticsEnabled = () -> managed.statisticsEnabled() && policySource.policy().current().statistics();
        InventorySync inventories = new InventorySync(tasks, this::isEnabled, connector.client(), managed::inventorySync, managed::enderChestSync, () -> policySource.policy().current(), getSLF4JLogger());
        inventorySync = inventories;
        getServer().getPluginManager().registerEvents(inventories, this);
        connector.every3Seconds(inventories::poll);
        tasks.repeatGlobal(new IntervalTask(managed::inventorySyncIntervalSeconds, inventories::snapshotAll), 20L, 20L);

        ActivityTracker activity = new ActivityTracker(this, config.afkTimeoutSeconds());
        StatisticsCollector statistics = new StatisticsCollector(tasks, connector.client(), activity, managed::statisticsCategories, statisticsEnabled, getSLF4JLogger());
        getServer().getPluginManager().registerEvents(activity, this);
        getServer().getPluginManager().registerEvents(statistics, this);
        tasks.repeatGlobal(() -> {
            if (statisticsEnabled.getAsBoolean()) activity.tick();
        }, 20L, 20L);
        tasks.repeatGlobal(statistics::tick, 1L, 1L);
        tasks.repeatGlobal(new IntervalTask(managed::statisticsIntervalSeconds, statistics::startRound), 20L, 20L);

        connector.start();
    }

    @Override
    public void onDisable() {
        // Players were kicked before plugins are disabled: their final statistics and
        // inventory snapshots are in flight and awaited by stop(); unacknowledged
        // inventory results are re-sent once more.
        if (inventorySync != null) inventorySync.reportPending();
        if (connector != null) connector.stop(Duration.ofSeconds(5));
        if (tasks != null) tasks.cancelAll();
    }

    /**
     * 1.3 renamed the plugin to Nexora, so Paper's data folder is plugins/Nexora.
     * Moves plugins/NetworkManager (configuration, credentials, punishment cache)
     * once, keeping the server's registration.
     */
    private void migrateDataFolder() {
        java.nio.file.Path target = getDataFolder().toPath();
        java.nio.file.Path legacy = target.resolveSibling("NetworkManager");
        if (java.nio.file.Files.exists(target) || !java.nio.file.Files.isDirectory(legacy)) return;
        try {
            java.nio.file.Files.move(legacy, target);
            getSLF4JLogger().info("Moved plugins/NetworkManager to plugins/Nexora – configuration and credentials are kept.");
        } catch (java.io.IOException e) {
            getSLF4JLogger().error("Could not move plugins/NetworkManager to plugins/Nexora ({}). Move the folder manually and restart.", e.getMessage());
        }
    }
}
