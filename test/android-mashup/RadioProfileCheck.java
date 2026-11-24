package com.subsonic.player.mashup;

import android.content.Context;
import android.content.ContextWrapper;
import android.net.Uri;
import android.os.Looper;
import android.os.SystemClock;
import java.io.File;
import java.nio.file.Files;
import org.json.JSONObject;

/** Real SQLite/JNI/React bridge. The Quick fixture has a beat grid but no Deep features. */
public final class RadioProfileCheck {
    static void check(boolean condition, String detail) {
        if (!condition) throw new AssertionError(detail);
    }

    public static void main(String[] args) throws Exception {
        File root = new File(args[0]);
        System.load(new File(root, "libautomix_android.so").getPath());
        Looper.prepareMainLooper();
        Class<?> activity = Class.forName("android.app.ActivityThread");
        Object thread = activity.getMethod("systemMain").invoke(null);
        Context system = (Context)activity.getMethod("getSystemContext").invoke(thread);
        Context shell = system.createPackageContext("com.android.shell", 0);
        Context workspace = new ContextWrapper(shell) {
            @Override public Context getApplicationContext() { return this; }
            @Override public File getNoBackupFilesDir() { return root; }
            @Override public File getCacheDir() { return new File(root, "cache"); }
            @Override public File getFilesDir() { return new File(root, "files"); }
        };
        MashupBridgeCheck module = new MashupBridgeCheck(workspace);
        File song = new File(root, "song.wav");
        String uri = Uri.fromFile(song).toString();
        String absent = Uri.fromFile(new File(root, "deleted.wav")).toString();
        check(Boolean.TRUE.equals(module.call("readableAudio", uri)), "local file missing");
        check(Boolean.FALSE.equals(module.call("readableAudio", absent)), "deleted file accepted");
        long started = SystemClock.elapsedRealtime();
        String cached = module.call("cachedProfile", uri).toString();
        long lookup = SystemClock.elapsedRealtime() - started;
        JSONObject quick = new JSONObject(cached);
        check("Pending".equals(quick.getString("deep_status")), "lookup must preserve pending status");
        check(quick.getString("audio_fingerprint").length() == 64, "missing SHA-256");
        check(cached.equals(module.call("cachedProfile", uri)), "cache not repeatable");
        String session = java.util.UUID.randomUUID().toString();
        module.call("begin", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", session);
        JSONObject deep = new JSONObject(module.call("inspect", session, uri, "song").toString()).getJSONObject("profile");
        check("Complete".equals(deep.getString("deep_status")), "incomplete analysis");
        check(quick.getJSONArray("beats_secs").toString().equals(deep.getJSONArray("beats_secs").toString()), "beat grid changed");
        check(deep.getJSONArray("energy").length() > 0, "no energy");
        check(deep.getString("audio_fingerprint").equals(quick.getString("audio_fingerprint")), "hash changed");
        byte[] bytes = Files.readAllBytes(song.toPath());
        bytes[bytes.length - 1] ^= 1;
        Files.write(song.toPath(), bytes);
        check("null".equals(module.call("cachedProfile", uri)), "old analysis served after same-size replacement");
        System.out.println("RADIO_PROFILE_OK pending→complete, grid, SHA-256, changed bytes, removed file. lookupMs=" + lookup);
        for (String line : Files.readAllLines(new File("/proc/self/status").toPath())) {
            if (line.startsWith("VmHWM:")) System.out.println(line);
        }
        System.exit(0);
    }
}
