package com.subsonic.player.mashup;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import java.io.File;
import java.io.DataInputStream;
import java.io.BufferedInputStream;
import java.io.FileInputStream;
import java.lang.reflect.Method;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** app_process + D8, on a dedicated emulator. Exercises the actual mobile classes without packaging an APK. */
public final class MashupDeviceCheck {
    private static void check(boolean value, String message) {
        if (!value) throw new AssertionError(message);
    }
    static JSONObject clip(String source, String stem, String directory, double at, double duration) throws Exception {
        JSONObject clip = new JSONObject().put("sourcePath", source).put("stem", stem)
            .put("sourceStartSeconds", 1.2).put("timelineStartSeconds", at).put("durationSeconds", duration)
            .put("playbackRate", 1.04).put("pitchSemitones", 1).put("gainDb", -8)
            .put("fadeInSeconds", 0.03).put("fadeOutSeconds", 0.08);
        if (directory != null) clip.put("stemDirectory", directory);
        return clip;
    }
    public static void main(String[] args) throws Exception {
        File root = new File(args[0]);
        System.load(new File(root, "libautomix_android.so").getPath());
        File pendingDb = new File(root, "analysis.sqlite3");
        if (pendingDb.isFile()) {
            String fixture = new File(root, "eight-bars.wav").getPath();
            JSONObject before = new JSONObject(MashupNative.readProfile(fixture, pendingDb.getPath()));
            check(before.getString("deep_status").equals("Pending"), "expected a quick profile");
            JSONObject after = new JSONObject(MashupNative.finishPending(fixture, "pending-mashup-fixture", pendingDb.getPath(), (d,t) -> true));
            check(after.getString("deep_status").equals("Complete") && after.getJSONArray("energy").length() == 4, "finish partial profile");
            check(before.getJSONArray("beats_secs").toString().equals(after.getJSONArray("beats_secs").toString()), "changed stored beats");
            check(before.getJSONArray("downbeats_secs").toString().equals(after.getJSONArray("downbeats_secs").toString()), "changed stored downbeats");
            System.out.println("PENDING_GRID_REUSED");
        }
        String original = args[1], cache = args[2], rhythm = args[3], tone = args[4], models = args[5];
        File db = new File(root, "profiles.sqlite3");
        Class<?> automix = Class.forName("com.doublesymmetry.trackplayer.automix.RustAutoMix");
        Method analyze = automix.getMethod("analyze", String.class, String.class, String.class, String.class);
        long start = SystemClock.elapsedRealtime();
        analyze.invoke(null, rhythm, "fixture", db.getPath(), models);
        String notes = MashupNative.readProfile(rhythm, db.getPath());
        JSONObject profile = new JSONObject(notes);
        check(Math.abs(profile.getDouble("bpm") - 120) < 1.5, "grid for 120 BPM");
        check(profile.getJSONArray("phrase_starts_secs").length() > 1, "missing phrases");
        check(MashupNative.readProfile(rhythm, db.getPath()).equals(notes), "cache hit changed notes");
        JSONObject plan = new JSONObject().put("durationSeconds", 8).put("clips", new JSONArray()
            .put(clip(original, "instrumental", cache, 0, 8))
            .put(clip(rhythm, "mix", null, 2, 5))
            .put(clip(tone, "mix", null, 4, 4)));
        String session = UUID.randomUUID().toString(), key = UUID.randomUUID().toString();
        MashupFiles files = new MashupFiles(new File(root, "cache"), new File(root, "library"), "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        File output = files.preview(session, UUID.randomUUID().toString());
        long renderStart = SystemClock.elapsedRealtime();
        JSONObject metrics = new JSONObject(MashupNative.render(plan.toString(), output.getPath(), (done, total) -> true));
        long renderMs = SystemClock.elapsedRealtime() - renderStart;
        check(metrics.getInt("frames") == 384000 && metrics.getDouble("peak") < 0.981, "duration/headroom");
        try (DataInputStream wav = new DataInputStream(new BufferedInputStream(new FileInputStream(output)))) {
            check(output.length() == 44 + 384000L * 4, "truncated audio");
            check(wav.skipBytes(44) == 44, "header");
            double total = 0;
            for (int i = 0; i < 384000 * 2; i++) {
                double sample = Short.reverseBytes(wav.readShort()) / 32768.0;
                total += sample * sample;
            }
            check(total / 768000 > 0.00001, "silent audio");
        }
        files.save(key, output, notes);
        check(files.list().contains(key) && files.audio(key).length() == output.length(), "save");
        MashupFiles reopened = new MashupFiles(new File(root, "cache"), new File(root, "library"), "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        check(reopened.metadata(key).length() == notes.getBytes("UTF-8").length, "reopen");
        File cancelled = files.preview(session, UUID.randomUUID().toString());
        try { MashupNative.render(plan.toString(), cancelled.getPath(), (done, total) -> done == 0); throw new AssertionError("cancel"); }
        catch (IllegalStateException expected) { check(!cancelled.exists(), "partial WAV survived cancellation"); }
        System.out.println("DSP_OK " + metrics + " renderMs=" + renderMs + " analyzeAndChecksMs=" + (SystemClock.elapsedRealtime() - start));
        for (String line : java.nio.file.Files.readAllLines(new File("/proc/self/status").toPath())) {
            if (line.startsWith("VmHWM:")) System.out.println("HARNESS_" + line);
        }
        if (args.length > 6 && args[6].equals("preview")) {
            Looper.prepareMainLooper();
            Class<?> thread = Class.forName("android.app.ActivityThread");
            Object current = thread.getMethod("systemMain").invoke(null);
            Context system = (Context)thread.getMethod("getSystemContext").invoke(current);
            Context shell = system.createPackageContext("com.android.shell", 0);
            MashupBridgeCheck.run(shell, root, original, cache, rhythm, models);
            MashupPreview player = new MashupPreview(shell);
            Handler main = new Handler(Looper.getMainLooper());
            player.play(session, output, false);
            main.postDelayed(() -> {
                check(player.state(session).equals("playing"), "play");
                player.pause();
                check(player.state(session).equals("paused"), "pause");
                main.postDelayed(() -> {
                    player.play(session, output, false);
                    main.postDelayed(() -> {
                        player.stop();
                        check(player.state(session).equals("stopped"), "stop");
                        files.remove(key);
                        files.release(session);
                        check(!files.list().contains(key) && !output.exists(), "delete");
                        System.out.println("PREVIEW_AND_LIBRARY_OK");
                        System.exit(0);
                    }, 450);
                }, 1500);
            }, 700);
            Looper.loop();
        }
        files.remove(key);
        files.release(session);
        check(!files.list().contains(key) && !output.exists(), "remove");
    }
}
