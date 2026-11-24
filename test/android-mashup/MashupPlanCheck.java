package com.subsonic.player.mashup;

import android.os.SystemClock;
import org.json.JSONObject;
import java.io.File;
import java.nio.file.Files;

/** Runs the professional planner's serialized arrangement through the production Android JNI. */
public final class MashupPlanCheck {
    public static void main(String[] args) throws Exception {
        File directory = new File(args[0]);
        File output = new File(directory, "professional.wav");
        if (output.exists()) throw new IllegalStateException("Use a new output directory");
        System.load(new File(directory, "libautomix_android.so").getAbsolutePath());
        String plan = new String(Files.readAllBytes(new File(directory, "render-plan.json").toPath()),
                java.nio.charset.StandardCharsets.UTF_8);
        long start = SystemClock.elapsedRealtimeNanos();
        JSONObject meters = new JSONObject(MashupNative.render(plan, output.getAbsolutePath(), (done, total) -> true));
        double seconds = (SystemClock.elapsedRealtimeNanos() - start) / 1.0e9;
        long frames = Math.round(new JSONObject(plan).getDouble("durationSeconds") * 48000);
        if (meters.getLong("frames") != frames || output.length() != frames * 4 + 44) {
            throw new AssertionError("Unexpected render duration or WAV length");
        }
        JSONObject result = new JSONObject().put("meters", meters).put("wallSeconds", seconds);
        for (String line : Files.readAllLines(new File("/proc/self/status").toPath())) {
            if (line.startsWith("VmHWM:")) result.put("peakRssKiB", Long.parseLong(line.trim().split("\\s+")[1]));
        }
        System.out.println(result);
    }
}
