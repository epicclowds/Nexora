package dev.mnm.paper.scheduler;

import io.papermc.paper.threadedregions.scheduler.ScheduledTask;
import java.util.concurrent.TimeUnit;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.plugin.Plugin;

/**
 * {@link Tasks} on Paper's region-aware schedulers (EntityScheduler,
 * RegionScheduler, GlobalRegionScheduler, AsyncScheduler). The legacy
 * BukkitScheduler is never used: Folia rejects it.
 */
public final class RegionTasks implements Tasks {
    private final Plugin plugin;
    private final boolean regionized;

    public RegionTasks(Plugin plugin, boolean regionized) {
        this.plugin = plugin;
        this.regionized = regionized;
    }

    @Override
    public void global(Runnable task) {
        Bukkit.getGlobalRegionScheduler().execute(plugin, task);
    }

    @Override
    public Repeating repeatGlobal(Runnable task, long initialDelayTicks, long periodTicks) {
        ScheduledTask scheduled = Bukkit.getGlobalRegionScheduler().runAtFixedRate(plugin, t -> task.run(), Math.max(1, initialDelayTicks), Math.max(1, periodTicks));
        return scheduled::cancel;
    }

    @Override
    public boolean entity(Entity entity, Runnable task, Runnable retired) {
        return entity.getScheduler().run(plugin, t -> task.run(), retired) != null;
    }

    @Override
    public boolean entityLater(Entity entity, long delayTicks, Runnable task, Runnable retired) {
        return entity.getScheduler().runDelayed(plugin, t -> task.run(), retired, Math.max(1, delayTicks)) != null;
    }

    @Override
    public void region(Location location, Runnable task) {
        Bukkit.getRegionScheduler().execute(plugin, location, task);
    }

    @Override
    public void async(Runnable task) {
        Bukkit.getAsyncScheduler().runNow(plugin, t -> task.run());
    }

    /** Delayed asynchronous work (milliseconds), never on a tick thread. */
    public void asyncLater(Runnable task, long delayMillis) {
        Bukkit.getAsyncScheduler().runDelayed(plugin, t -> task.run(), Math.max(1, delayMillis), TimeUnit.MILLISECONDS);
    }

    @Override
    public boolean ownsEntity(Entity entity) {
        return Bukkit.isOwnedByCurrentRegion(entity);
    }

    @Override
    public boolean ownsLocation(Location location) {
        return Bukkit.isOwnedByCurrentRegion(location);
    }

    @Override
    public boolean onGlobalThread() {
        return Bukkit.isGlobalTickThread();
    }

    @Override
    public boolean regionized() {
        return regionized;
    }

    @Override
    public void cancelAll() {
        Bukkit.getGlobalRegionScheduler().cancelTasks(plugin);
        Bukkit.getAsyncScheduler().cancelTasks(plugin);
    }
}
