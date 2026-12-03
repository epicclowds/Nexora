package dev.mnm.paper;

import io.papermc.paper.ServerBuildInfo;
import java.util.Locale;
import org.bukkit.Bukkit;

/**
 * Detected server software. The name comes from the server's own brand
 * (Paper's ServerBuildInfo: "Paper", "Folia", "Canvas", …), never from which
 * APIs happen to exist – Canvas is only reported as Canvas when it says so.
 * Region threading is detected from Folia's regionised server class, which is
 * present on Folia and its forks only.
 */
record ServerSoftware(String name, String version, boolean regionThreading) {

    static final String REGIONIZED_SERVER_CLASS = "io.papermc.paper.threadedregions.RegionizedServer";

    static ServerSoftware detect() {
        String name;
        String version;
        try {
            ServerBuildInfo info = ServerBuildInfo.buildInfo();
            name = info.brandName();
            version = info.asString(ServerBuildInfo.StringRepresentation.VERSION_FULL);
        } catch (RuntimeException | LinkageError e) {
            name = Bukkit.getName();
            version = Bukkit.getVersion();
        }
        return new ServerSoftware(name == null || name.isBlank() ? Bukkit.getName() : name, truncate(version), classPresent(REGIONIZED_SERVER_CLASS));
    }

    static boolean classPresent(String className) {
        try {
            Class.forName(className, false, ServerSoftware.class.getClassLoader());
            return true;
        } catch (ClassNotFoundException | LinkageError e) {
            return false;
        }
    }

    /** "Canvas" / "Folia" / "Paper" / other forks. */
    String family() {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.contains("canvas")) return "Canvas";
        if (n.contains("folia")) return "Folia";
        if (n.contains("paper")) return "Paper";
        return regionThreading ? "Folia-based fork (" + name + ")" : name;
    }

    private static String truncate(String value) {
        if (value == null) return null;
        return value.length() > 128 ? value.substring(0, 128) : value;
    }
}
