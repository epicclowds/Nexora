package dev.mnm.paper.scheduler;

import org.bukkit.Location;
import org.bukkit.entity.Entity;

/**
 * Where plugin code runs. Paper has one main thread; Folia and Canvas tick
 * regions in parallel, so every operation must run on the thread that owns
 * its data:
 *
 * <ul>
 *   <li>{@link #entity} – anything that reads or changes a player (inventory, Ender Chest,
 *       statistics, persistent data, kicks). Follows the entity across regions.
 *   <li>{@link #region} – blocks and other world state at a location.
 *   <li>{@link #global} – server-wide state that belongs to no region (e.g. the player list count).
 *       Not a replacement for a main thread: it may not touch entities or blocks.
 *   <li>{@link #async} – HTTP, serialisation and other work that touches no Minecraft state.
 * </ul>
 *
 * The implementation uses Paper's region-aware schedulers, which Paper runs on
 * its main thread and Folia/Canvas on the owning region – the same code is
 * correct on all three.
 */
public interface Tasks {

    /** A repeating task that can be cancelled. */
    interface Repeating {
        void cancel();
    }

    void global(Runnable task);

    Repeating repeatGlobal(Runnable task, long initialDelayTicks, long periodTicks);

    /**
     * Runs {@code task} on the thread that owns {@code entity}. {@code retired}
     * runs instead if the entity was removed (player left) before the task ran.
     *
     * @return false if the entity is already removed (neither callback runs)
     */
    boolean entity(Entity entity, Runnable task, Runnable retired);

    boolean entityLater(Entity entity, long delayTicks, Runnable task, Runnable retired);

    void region(Location location, Runnable task);

    void async(Runnable task);

    /** Whether the current thread may access {@code entity}. */
    boolean ownsEntity(Entity entity);

    boolean ownsLocation(Location location);

    /** Whether the current thread is the global region (Folia) or the main thread (Paper). */
    boolean onGlobalThread();

    /** Folia-style regionised multithreading (no single main thread). */
    boolean regionized();

    void cancelAll();
}
