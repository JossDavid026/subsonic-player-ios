package com.subsonic.player.mashup;

import android.content.Context;
import android.content.ContextWrapper;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Looper;
import com.subsonic.player.stems.OptionalPreparation;
import java.io.File;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.security.MessageDigest;
import org.json.JSONObject;

public final class WhisperPreparationCheck {
    private static final String SCOPE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private static final String OTHER = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    private static void check(boolean condition, String detail) {
        if (!condition) throw new AssertionError(detail);
    }

    private static void rejects(Runnable request, String detail) {
        try {
            request.run();
        } catch (IllegalStateException expected) {
            return;
        }
        throw new AssertionError(detail);
    }

    private static JSONObject status(WhisperPreparation queue) throws Exception {
        return new JSONObject(queue.status(SCOPE));
    }

    public static void main(String[] args) throws Exception {
        File directory = new File(args[0]);
        Looper.prepareMainLooper();
        Class<?> activityThread = Class.forName("android.app.ActivityThread");
        Object thread = activityThread.getMethod("systemMain").invoke(null);
        Context system = (Context) activityThread.getMethod("getSystemContext").invoke(thread);
        Context shell = system.createPackageContext("com.android.shell", 0);
        Method preferences = shell.getClass().getMethod("getSharedPreferences", File.class, int.class);
        preferences.setAccessible(true);
        Context workspace = new ContextWrapper(shell) {
            @Override public File getNoBackupFilesDir() { return directory; }
            @Override public SharedPreferences getSharedPreferences(String key, int mode) {
                try {
                    return (SharedPreferences) preferences.invoke(shell, new File(directory, key + ".xml"), mode);
                } catch (ReflectiveOperationException error) {
                    throw new IllegalStateException(error);
                }
            }
        };

        File song = new File(directory, "voice.wav");
        String uri = Uri.fromFile(song).toString();
        StringBuilder hash = new StringBuilder();
        for (byte value : MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(song.toPath()))) {
            hash.append(String.format("%02x", value & 255));
        }
        String fingerprint = hash.toString();

        WhisperPreparation queue = new WhisperPreparation(workspace, (source, path) -> null);
        queue.activate(SCOPE);
        check(queue.getSupported(), "x86_64 bridge not loaded");
        check("rapid".equals(status(queue).getString("quality")), "unexpected planning default");
        check("off".equals(status(queue).getString("mode")), "recognition not opt-in");
        rejects(() -> queue.modelAction(SCOPE, "download"), "download allowed when disabled");
        rejects(() -> queue.enqueue(SCOPE, uri, fingerprint, "Voz", false), "disabled job was queued");
        check(queue.getProvider().invoke().isEmpty(), "disabled work available");

        queue.configure(SCOPE, "quality", "detailed");
        check("off".equals(status(queue).getString("mode")), "planning quality changed permission");
        queue.configure(SCOPE, "mode", "demand");
        check("detailed".equals(status(queue).getString("quality")), "recognition changed planning quality");
        rejects(() -> queue.enqueue(SCOPE, uri, fingerprint, "Voz", true), "demand started automatic work");
        queue.configure(SCOPE, "mode", "automatic");
        queue.enqueue(SCOPE, uri, fingerprint, "Voz", true);
        queue.enqueue(SCOPE, uri, fingerprint, "Voz duplicada", true);
        check(queue.getProvider().invoke().size() == 1, "same recording queued twice");
        OptionalPreparation task = queue.getProvider().invoke().get(0);
        check(!task.getCanStart().invoke(false, false), "automatic job can start without charging");
        check(!task.getCanStart().invoke(true, true), "job can run over playback");

        MashupResources resources = MashupResources.INSTANCE;
        resources.setPreview(true);
        check(!task.getCanStart().invoke(true, false), "job can run over a Mashup preview");
        resources.setPreview(false);
        resources.musical(() -> {
            check(!task.getCanStart().invoke(true, false), "job can run over a musical render");
            return null;
        });
        check(task.getCanStart().invoke(true, false), "charging/idle fixture cannot run the job");
        task.getRun().invoke(() -> !task.getCurrent().invoke(), percent -> {
            if (percent >= 10) resources.setPreview(true);
            return kotlin.Unit.INSTANCE;
        });
        check(resources.getPreview(), "job failed before the interrupt");
        resources.setPreview(false);
        check("pending".equals(status(queue).getJSONObject("tracks").getJSONObject(fingerprint).getString("state")),
            "preview interrupt did not defer the job");

        queue.configure(SCOPE, "mode", "off");
        check(!task.getCurrent().invoke() && queue.getProvider().invoke().isEmpty(), "disabled job remains active");
        check("cancelled".equals(status(queue).getJSONObject("tracks").getJSONObject(fingerprint).getString("state")),
            "pending job was not cancelled");
        queue.activate(OTHER);
        rejects(() -> queue.status(SCOPE), "previous library still active");
        check("off".equals(new JSONObject(queue.status(OTHER)).getString("mode")), "library leaked the opt-in");

        WhisperPreparation restored = new WhisperPreparation(workspace, (source, path) -> null);
        restored.activate(SCOPE);
        check("detailed".equals(status(restored).getString("quality")), "planning preference did not persist");
        check("off".equals(status(restored).getString("mode")), "disabled state did not persist");
        check(restored.getProvider().invoke().isEmpty(), "cancelled work resumed");

        restored.modelAction(SCOPE, "remove");
        check("missing".equals(status(restored).getJSONObject("model").getString("state")), "model was not removed");
        System.out.println("WHISPER_PREPARATION_OK independent settings, opt-in, queue dedup, playback and render gates, real inference abort, scope and disk persistence, model removal");
        System.exit(0);
    }
}
