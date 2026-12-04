package com.subsonic.player.mashup;

import android.content.Context;
import android.content.ContextWrapper;
import android.content.SharedPreferences;
import android.net.Uri;
import android.system.Os;
import java.io.File;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/** Exercises the production RN module against a private test workspace, including file URI to descriptor resolution. */
final class MashupBridgeCheck {
    private final Object module;
    private final Class<?> promiseClass = Class.forName("com.facebook.react.bridge.Promise");
    private final String session = UUID.randomUUID().toString();
    private final String scope = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    MashupBridgeCheck(Context workspace) throws Exception {
        Class<?> contextType = Class.forName("com.facebook.react.bridge.ReactApplicationContext");
        Object react = Class.forName("com.facebook.react.bridge.BridgeReactContext").getConstructor(Context.class).newInstance(workspace);
        module = Class.forName("com.subsonic.player.mashup.MashupModule").getConstructor(contextType).newInstance(react);
    }

    Object call(String method, Object... args) throws Exception {
        CompletableFuture<Object> result = new CompletableFuture<>();
        Object promise = Proxy.newProxyInstance(promiseClass.getClassLoader(), new Class<?>[]{promiseClass}, (proxy, invoked, values) -> {
            if (invoked.getName().equals("resolve")) result.complete(values[0]);
            if (invoked.getName().equals("reject")) result.completeExceptionally(new Exception(Arrays.toString(values)));
            return null;
        });
        Object[] params = Arrays.copyOf(args, args.length + 1);
        params[args.length] = promise;
        for (Method entry : module.getClass().getMethods()) {
            if (entry.getName().equals(method) && entry.getParameterCount() == params.length) {
                entry.invoke(module, params);
                return result.get(90, TimeUnit.SECONDS);
            }
        }
        throw new AssertionError("Missing native bridge method " + method);
    }

    static void run(Context shell, File root, String original, String cache, String rhythm, String models) throws Exception {
        String name = UUID.randomUUID().toString();
        Context workspace = new ContextWrapper(shell) {
            @Override public Context getApplicationContext() { return this; }
            @Override public File getNoBackupFilesDir() { return root; }
            @Override public File getCacheDir() { return new File(root, "bridge-cache"); }
            @Override public File getFilesDir() { return new File(root, "bridge-files"); }
            @Override public SharedPreferences getSharedPreferences(String key, int mode) {
                return shell.getSharedPreferences("mashup-harness-" + name + "-" + key, mode);
            }
        };
        String hash = new File(cache).getName();
        File stemCache = new File(workspace.getCacheDir(), "stems/scnet-int8-98228931-v1");
        if (!stemCache.mkdirs()) throw new AssertionError("stem fixture");
        Os.symlink(cache, new File(stemCache, hash).toString());
        File source = new File(original);
        android.system.StructStat stat = Os.stat(original);
        String identity = stat.st_dev + ":" + stat.st_ino + ":" + stat.st_size + ":" + source.lastModified();
        JSONObject entry = new JSONObject().put("identity", identity).put("task", name).put("title", "Fixture").put("phase", "ready")
            .put("hash", hash).put("done", 1).put("total", 1).put("gains", new JSONArray()).put("error","").put("compared",false).put("saved",false);
        workspace.getSharedPreferences("stems-scnet-v1",0).edit().putString(original,entry.toString()).commit();
        Os.symlink(models, new File(root,"automix-small1-v1").getPath());
        MashupBridgeCheck test = new MashupBridgeCheck(workspace);
        try {
            test.call("begin",test.scope,test.session);
            String baseUri = Uri.fromFile(source).toString(), layerUri = Uri.fromFile(new File(rhythm)).toString();
            JSONObject base = new JSONObject((String)test.call("inspect",test.session,baseUri,"base"));
            JSONObject layer = new JSONObject((String)test.call("inspect",test.session,layerUri,"layer"));
            if (!base.getBoolean("hasStems") || layer.getBoolean("hasStems")) throw new AssertionError("stem availability");
            test.call("activateLanguage",test.scope);
            test.call("configureLanguage",test.scope,"quality","detailed");
            JSONObject settings = new JSONObject((String)test.call("languageStatus",test.scope));
            if (!"off".equals(settings.getString("mode")) || !"detailed".equals(settings.getString("quality")))
                throw new AssertionError("independent native controls");
            String baseHash = base.getJSONObject("profile").getString("audio_fingerprint");
            JSONObject lrc = new JSONObject().put("source","lrc").put("state","ready").put("fingerprint",baseHash)
                .put("provenance","selected").put("revision",baseHash).put("coverage",new JSONArray())
                .put("observations",new JSONArray().put(new JSONObject().put("kind","line").put("text","Línea de prueba")
                    .put("startSeconds",2.5).put("textConfidence",0.9).put("timeConfidence",0.67)));
            test.call("storeMashupLrc",test.scope,baseUri,baseHash,lrc.toString());
            JSONObject notes = new JSONObject((String)test.call("languageEvidence",test.scope,baseUri,baseHash,false));
            if (notes.has("whisper") || !lrc.toString().equals(notes.getJSONObject("lrc").toString()))
                throw new AssertionError("LRC unavailable with Whisper disabled");
            JSONArray sources = new JSONArray()
                .put(new JSONObject().put("id","base").put("uri",baseUri).put("fingerprint",base.getJSONObject("profile").getString("audio_fingerprint")))
                .put(new JSONObject().put("id","layer").put("uri",layerUri).put("fingerprint",layer.getJSONObject("profile").getString("audio_fingerprint")));
            JSONArray clips = new JSONArray().put(MashupDeviceCheck.clip("", "instrumental", null, 0, 4).put("trackId","base"))
                .put(MashupDeviceCheck.clip("", "mix", null, 1, 3).put("trackId","layer"));
            JSONObject plan = new JSONObject().put("durationSeconds",4).put("clips",clips).put("sources",sources);
            String key = UUID.randomUUID().toString(), id = UUID.randomUUID().toString();
            JSONObject stats = new JSONObject((String)test.call("render",test.scope,test.session,key,plan.toString()));
            if (stats.getInt("frames") != 192000) throw new AssertionError("PCM frame count through RN bridge");
            sources.getJSONObject(0).put("fingerprint", "changed");
            try {
                test.call("render",test.scope,test.session,UUID.randomUUID().toString(),plan.toString());
                throw new AssertionError("stale source accepted");
            } catch (java.util.concurrent.ExecutionException expected) {
                if (!expected.toString().contains("fuente cambió")) throw expected;
            }
            String metadata = new JSONObject().put("header",new JSONObject().put("id",id)).toString();
            test.call("save",test.scope,test.session,key,false,id,metadata);
            if (!test.call("list",test.scope,test.session).toString().contains(id)) throw new AssertionError("project list");
            if (!test.call("open",test.scope,test.session,id).toString().contains("mix.wav")) throw new AssertionError("saved WAV");
            test.call("remove",test.scope,test.session,id);
            if (!"[]".equals(test.call("list",test.scope,test.session))) throw new AssertionError("delete project");
            System.out.println("RN_BRIDGE_OK notes, LRC with Whisper off, scoped files, separated clips, stale-source rejection, save/open/remove");
        } finally {
            workspace.getSharedPreferences("stems-scnet-v1",0).edit().clear().commit();
            workspace.getSharedPreferences("mashup-language-preparation",0).edit().clear().commit();
            test.module.getClass().getMethod("invalidate").invoke(test.module);
        }
    }
}
