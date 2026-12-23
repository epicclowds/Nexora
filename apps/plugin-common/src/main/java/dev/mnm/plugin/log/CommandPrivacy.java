package dev.mnm.plugin.log;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Privacy rules for command logging, applied before an entry is queued: the
 * original text of a redacted argument never leaves the server. Same rules as
 * packages/shared-types/src/command-privacy.ts (which the backend applies again
 * before storing); both are tested against the same vectors.
 */
public final class CommandPrivacy {
    public static final String REDACTED = "[REDACTED]";
    private static final int MAX_NAME = 64;
    private static final int MAX_ARGUMENTS = 512;

    /** Arguments are never recorded. Built in: the dashboard can add commands but not remove these. */
    static final Set<String> ALWAYS_REDACTED = Set.of(
            // Authentication, two-factor codes and account recovery
            "2fa", "auth", "authme", "captcha", "changepass", "changepassword", "changepw", "email", "forgotpassword", "l", "log", "login", "logpass",
            "otp", "pass", "password", "passwd", "pin", "recover", "recovery", "reg", "register", "resetpassword", "setpassword", "token", "totp", "unregister", "verify",
            // Private messages and mail
            "channel", "dm", "emsg", "epm", "er", "etell", "ewhisper", "m", "mail", "message", "msg", "p", "party", "pc", "pm", "r", "reply", "t", "teammsg", "tell", "tm", "w", "whisper");

    /** "nexora link CODE": the subcommand is kept, everything after it is not. */
    private static final Set<String> LINK_COMMANDS = Set.of("nexora", "nm", "networkmanager");

    private static final int FLAGS = Pattern.CASE_INSENSITIVE;
    private static final Pattern SPACE = Pattern.compile("\\s+", Pattern.UNICODE_CHARACTER_CLASS);
    private static final Pattern SECRET_WORD = Pattern.compile("^-{0,2}(password|passwd|passphrase|pass|pwd|secret|token|api[-_]?key|key|auth|credentials?|recovery(?:[-_]?code)?|otp|pin|code)[:=]?$", FLAGS);
    private static final Pattern SECRET_ASSIGNMENT = Pattern.compile("(password|passwd|pwd|secret|token|api[-_]?key|credential|auth)[^=:\\s]{0,16}[=:].", FLAGS);
    private static final Pattern URL_CREDENTIALS = Pattern.compile("[a-z][a-z0-9+.-]*://[^\\s/@]*:[^\\s/@]*@", FLAGS);
    private static final Pattern JWT = Pattern.compile("eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{4,}");
    private static final Pattern KNOWN_TOKEN = Pattern.compile("(nxe_|mnm_|ghp_|github_pat_|sk-|sk_|xox[a-z]-)[A-Za-z0-9]");
    private static final Pattern UUID = Pattern.compile("^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$", FLAGS);
    private static final Pattern LONG_TOKEN = Pattern.compile("^(?=.*[0-9])(?=.*[A-Za-z])[A-Za-z0-9+/_=-]{24,}$");
    private static final Pattern CHAT_CREDENTIALS = Pattern.compile("^\\s*[/.,!\\\\7&-]{0,2}\\s*(login|register|reg|changepassword|changepass|2fa|totp)\\s+\\S", FLAGS);
    private static final Pattern LEADING_SLASHES = Pattern.compile("^/+\\s*");
    private static final Pattern NAME_JUNK = Pattern.compile("[\\x00-\\x1f\\x7f\\u00a7]");
    private static final Pattern CONTROL = Pattern.compile("[\\x00-\\x1f\\x7f]");

    /** Rules from the dashboard. {@code approvedOnly=false}: arguments of every command are redacted. */
    public record Rules(boolean approvedOnly, Set<String> full, Set<String> sensitive) {
        static final Rules STRICT = new Rules(false, Set.of(), Set.of());

        static Rules from(JsonObject commands) {
            boolean approvedOnly = commands.has("argumentPolicy") && "APPROVED_ONLY".equals(commands.get("argumentPolicy").getAsString());
            return new Rules(approvedOnly, strings(commands.get("full")), strings(commands.get("sensitive")));
        }
    }

    /** {@code arguments} is null when the command was sent without arguments. */
    public record Redacted(String name, String arguments) {}

    private CommandPrivacy() {}

    static Set<String> strings(JsonElement element) {
        if (!(element instanceof JsonArray array)) return Set.of();
        Set<String> out = new HashSet<>();
        array.forEach(e -> out.add(e.getAsString().toLowerCase(Locale.ROOT)));
        return Set.copyOf(out);
    }

    /** Applies the rules to a command line with or without the leading slash. */
    public static Redacted redact(String line, Rules rules) {
        String trimmed = LEADING_SLASHES.matcher(line.strip()).replaceFirst("");
        String[] split = SPACE.split(trimmed, 2);
        String name = NAME_JUNK.matcher(split[0]).replaceAll("").toLowerCase(Locale.ROOT);
        if (name.length() > MAX_NAME) name = name.substring(0, MAX_NAME);
        String arguments = split.length < 2 ? "" : CONTROL.matcher(split[1]).replaceAll(" ").strip();
        if (arguments.isEmpty()) return new Redacted(name, null);
        if (contains(ALWAYS_REDACTED, name) || contains(rules.sensitive(), name)) return new Redacted(name, REDACTED);
        String[] parts = SPACE.split(arguments);
        if (LINK_COMMANDS.contains(bare(name)) && parts[0].equalsIgnoreCase("link")) return new Redacted(name, parts.length == 1 ? "link" : "link " + REDACTED);
        if (!rules.approvedOnly() || !contains(rules.full(), name)) return new Redacted(name, REDACTED);

        List<String> out = new ArrayList<>(parts.length);
        for (String part : parts) {
            if (part.equals(REDACTED) || looksSecret(part)) {
                out.add(REDACTED);
                continue;
            }
            out.add(part);
            if (SECRET_WORD.matcher(part).matches() && out.size() < parts.length) {
                out.add(REDACTED);
                break;
            }
        }
        String joined = String.join(" ", out);
        return new Redacted(name, joined.length() > MAX_ARGUMENTS ? joined.substring(0, MAX_ARGUMENTS) : joined);
    }

    /** Login commands typed as chat by mistake ("7login secret"): everything after the command word is removed. */
    public static String redactChat(String message) {
        Matcher m = CHAT_CREDENTIALS.matcher(message);
        return m.find() ? m.group(1).toLowerCase(Locale.ROOT) + " " + REDACTED : message;
    }

    /** "authme:login" → "login": rules always apply to the bare name. */
    static String bare(String name) {
        return name.substring(name.lastIndexOf(':') + 1);
    }

    static boolean contains(Set<String> commands, String name) {
        return commands.contains(name) || commands.contains(bare(name));
    }

    private static boolean looksSecret(String argument) {
        if (UUID.matcher(argument).matches()) return false;
        return SECRET_ASSIGNMENT.matcher(argument).find() || URL_CREDENTIALS.matcher(argument).find() || JWT.matcher(argument).find()
                || KNOWN_TOKEN.matcher(argument).find() || LONG_TOKEN.matcher(argument).matches();
    }
}
