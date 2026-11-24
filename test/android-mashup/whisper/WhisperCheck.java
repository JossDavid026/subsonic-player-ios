package com.subsonic.player.mashup;

import android.os.SystemClock;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileReader;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.io.RandomAccessFile;
import java.security.MessageDigest;

public final class WhisperCheck {
    private static final String SCOPE = "library/one";
    private static final String OTHER_SCOPE = "library/two";

    public static void main(String[] args) throws Exception {
        System.load(args[0]);
        String db = args[1];
        String audio = args[2];
        String model = args[3];
        String stemDirectory = args.length > 4 ? args[4] : null;
        String fingerprint = fingerprint(audio);
        require(WhisperNative.read(db, SCOPE, audio, fingerprint) == null, "empty transcription cache");

        String lrcRevision = "a".repeat(64);
        String lrc = new JSONObject()
            .put("source", "lrc").put("state", "ready").put("revision", lrcRevision)
            .put("fingerprint", fingerprint).put("provenance", "local")
            .put("coverage", new JSONArray())
            .put("observations", new JSONArray().put(new JSONObject()
                .put("kind", "line").put("text", "Música en español 🎵")
                .put("startSeconds", 1).put("endSeconds", JSONObject.NULL)
                .put("textConfidence", 1).put("timeConfidence", 0.8)))
            .toString();
        require(lrc.equals(WhisperNative.storeLrc(db, SCOPE, audio, fingerprint, lrc)), "write LRC");
        require(lrc.equals(WhisperNative.readLrc(db, SCOPE, audio, fingerprint)), "Unicode LRC round trip");
        require(WhisperNative.readLrc(db, OTHER_SCOPE, audio, fingerprint) == null, "LRC scope isolation");
        String lrcEvents = events(lrcRevision);
        require(lrcEvents.equals(WhisperNative.storeEvents(db, SCOPE, audio, fingerprint, "lrc", lrcEvents)),
            "persist LRC event snapshot");
        require(lrcEvents.equals(WhisperNative.readEvents(db, SCOPE, audio, fingerprint, "lrc", 1, "rapid")),
            "read LRC event snapshot");
        require(WhisperNative.readEvents(db, SCOPE, audio, fingerprint, "lrc", 2, "rapid") == null,
            "event detector version isolation");
        require(WhisperNative.readEvents(db, SCOPE, audio, fingerprint, "lrc", 1, "detailed") == null,
            "event planning quality isolation");
        String updatedLrc = new JSONObject(lrc).put("revision", "b".repeat(64)).toString();
        WhisperNative.storeLrc(db, SCOPE, audio, fingerprint, updatedLrc);
        require(WhisperNative.readEvents(db, SCOPE, audio, fingerprint, "lrc", 1, "rapid") == null,
            "edited LRC invalidates derived events");

        String bogusModel = db + ".invalid-model";
        try (var invalid = new RandomAccessFile(bogusModel, "rw")) {
            invalid.setLength(new File(model).length());
            try {
                WhisperNative.transcribe(db, SCOPE, audio, fingerprint, stemDirectory, bogusModel, new WhisperControl());
                throw new AssertionError("corrupt model accepted");
            } catch (IOException expected) {
                require(!(expected instanceof InterruptedIOException), "model digest rejection");
            }
        }

        long began = SystemClock.elapsedRealtime();
        WhisperControl pause = new WhisperControl() {
            long last;
            @Override public boolean shouldAbort() {
                if (percent < 10 || SystemClock.elapsedRealtime() - last < 100) {
                    return false;
                }
                last = SystemClock.elapsedRealtime();
                try {
                    return WhisperNative.read(db, SCOPE, audio, fingerprint) != null;
                } catch (IOException error) {
                    throw new IllegalStateException("read while transcribing", error);
                }
            }
        };
        try {
            WhisperNative.transcribe(db, SCOPE, audio, fingerprint, stemDirectory, model, pause);
            throw new AssertionError("checkpoint did not trigger cancellation");
        } catch (InterruptedIOException expected) {
            System.out.println("cancelled after checkpoint");
        }
        JSONObject partial = new JSONObject(WhisperNative.read(db, SCOPE, audio, fingerprint));
        require("partial".equals(partial.getString("state")), "partial state retained");
        JSONArray firstCoverage = partial.getJSONArray("coverage");
        require(firstCoverage.length() == 1, "only completed window committed");
        require(firstCoverage.getJSONObject(0).getDouble("endSeconds") == 20, "first window clock");
        String partialEvents = events(partial.getString("evidenceDigest"));
        require(partialEvents.equals(WhisperNative.storeEvents(db, SCOPE, audio, fingerprint, "whisper", partialEvents)),
            "persist partial Whisper event snapshot");

        WhisperControl resume = new WhisperControl();
        String ready = WhisperNative.transcribe(db, SCOPE, audio, fingerprint, stemDirectory, model, resume);
        JSONObject result = new JSONObject(ready);
        require("ready".equals(result.getString("state")) && resume.percent == 100, "ready and completed progress");
        require(result.getString("reader").startsWith(stemDirectory == null ? "original/" : "vocal/"),
            "chosen PCM source recorded");
        require(ready.equals(WhisperNative.read(db, SCOPE, audio, fingerprint)), "complete result reused");
        require(WhisperNative.read(db, OTHER_SCOPE, audio, fingerprint) == null, "Whisper scope isolation");
        require(WhisperNative.readEvents(db, SCOPE, audio, fingerprint, "whisper", 1, "rapid") == null,
            "new coverage invalidates derived events");
        require(WhisperNative.storeEvents(db, SCOPE, audio, fingerprint, "whisper", partialEvents) == null,
            "stale snapshot cannot overwrite newer evidence");
        String readyEvents = events(result.getString("evidenceDigest"));
        require(readyEvents.equals(WhisperNative.storeEvents(db, SCOPE, audio, fingerprint, "whisper", readyEvents)),
            "persist complete Whisper event snapshot");
        require(readyEvents.equals(WhisperNative.readEvents(db, SCOPE, audio, fingerprint, "whisper", 1, "rapid")),
            "restore complete Whisper event snapshot");

        JSONArray coverage = result.getJSONArray("coverage");
        require(coverage.length() == 2, "resumed exactly one window");
        require(coverage.getJSONObject(1).getDouble("startSeconds") == 20, "no coverage gap");
        require(Math.abs(coverage.getJSONObject(1).getDouble("endSeconds") - 36) < 0.01, "coverage through EOF");
        JSONArray observations = result.getJSONArray("observations");
        int words = 0;
        int segments = 0;
        for (int index = 0; index < observations.length(); ++index) {
            JSONObject observation = observations.getJSONObject(index);
            double start = observation.getDouble("startSeconds");
            double end = observation.getDouble("endSeconds");
            require(start >= 0 && end > start && end <= 36, "source clock");
            require(observation.getDouble("textConfidence") >= 0 && observation.getDouble("timeConfidence") >= 0,
                "independent confidence");
            words += "word".equals(observation.getString("kind")) ? 1 : 0;
            segments += "segment".equals(observation.getString("kind")) ? 1 : 0;
        }
        require(words > 0 && segments > 0, "word and segment observations");

        try (var original = new RandomAccessFile(audio, "rw")) {
            long last = original.length() - 1;
            original.seek(last);
            int byteValue = original.read();
            original.seek(last);
            original.write(byteValue ^ 1);
        }
        try {
            WhisperNative.read(db, SCOPE, audio, fingerprint);
            throw new AssertionError("cached transcript leaked after same-size replacement");
        } catch (IOException expected) {
            String changed = fingerprint(audio);
            require(WhisperNative.read(db, SCOPE, audio, changed) == null, "changed file Whisper miss");
            require(WhisperNative.readLrc(db, SCOPE, audio, changed) == null, "changed file LRC miss");
        }
        System.out.println("Whisper JNI: words=" + words + " segments=" + segments + " language="
            + result.getString("language") + " elapsed_ms=" + (SystemClock.elapsedRealtime() - began)
            + " peak_rss_kib=" + peakRssKiB());
    }

    private static long peakRssKiB() throws IOException {
        try (var status = new BufferedReader(new FileReader("/proc/self/status"))) {
            for (String line; (line = status.readLine()) != null;) {
                if (line.startsWith("VmHWM:")) {
                    return Long.parseLong(line.strip().split("\\s+")[1]);
                }
            }
        }
        return -1;
    }

    private static String events(String evidenceDigest) throws Exception {
        return new JSONObject().put("evidenceDigest", evidenceDigest).put("eventVersion", 1)
            .put("quality", "rapid").put("events", new JSONArray()).toString();
    }

    private static String fingerprint(String path) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (var input = new FileInputStream(path)) {
            byte[] block = new byte[65536];
            for (int count; (count = input.read(block)) >= 0;) {
                digest.update(block, 0, count);
            }
        }
        StringBuilder hex = new StringBuilder();
        for (byte value : digest.digest()) {
            hex.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
        }
        return hex.toString();
    }

    private static void require(boolean condition, String name) {
        if (!condition) {
            throw new AssertionError(name);
        }
    }
}

// Mirrors the static native surface in the mobile Kotlin class for app_process.
final class WhisperNative {
    static native String read(String db, String scope, String audio, String fingerprint) throws IOException;
    static native String transcribe(String db, String scope, String audio, String fingerprint,
        String stems, String model, WhisperControl control) throws IOException;
    static native String readLrc(String db, String scope, String audio, String fingerprint) throws IOException;
    static native String storeLrc(String db, String scope, String audio, String fingerprint, String encoded)
        throws IOException;
    static native String readEvents(String db, String scope, String audio, String fingerprint,
        String source, int version, String quality) throws IOException;
    static native String storeEvents(String db, String scope, String audio, String fingerprint,
        String source, String encoded) throws IOException;
}

class WhisperControl {
    volatile int percent = -1;
    public boolean shouldAbort() { return false; }
    public void progress(int value) {
        if (value < percent || value > 100) {
            throw new IllegalArgumentException("Non-monotonic Whisper progress " + value);
        }
        percent = value;
    }
}
